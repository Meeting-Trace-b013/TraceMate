import json

import numpy as np
import pytest
import soundfile as sf

from tests.helpers import synthetic_track
from tracemate_speech.audio import SAMPLE_RATE
from tracemate_speech.cli import main
from tracemate_speech.config import build_engines, load_env_file
from tracemate_speech.engines.base import EngineUnavailable
from tracemate_speech.engines.groq import GroqWhisper


class Response:
    def __init__(self, status, body=None, headers=None, text=""):
        self.status_code = status
        self._body = body or {}
        self.headers = headers or {}
        self.text = text

    def json(self):
        return self._body


class FakePost:
    def __init__(self, *responses):
        self.responses = list(responses)
        self.calls = []

    def __call__(self, url, **kwargs):
        self.calls.append({"url": url, **kwargs})
        item = self.responses.pop(0)
        if isinstance(item, Exception):
            raise item
        return item


BODY = {
    "language": "arabic",
    "segments": [
        {"start": 0.0, "end": 1.5, "text": " هنخلص بكرة ", "avg_logprob": -0.2, "no_speech_prob": 0.01},
        {"start": 1.5, "end": 3.0, "text": "the deadline", "avg_logprob": -0.3, "compression_ratio": 1.1},
    ],
    "words": [
        {"word": "هنخلص", "start": 0.1, "end": 0.6},
        {"word": "بكرة", "start": 0.7, "end": 1.2},
        {"word": "deadline", "start": 2.0, "end": 2.6},
    ],
}


def groq(post, sleep=lambda s: None):
    return GroqWhisper("whisper-large-v3", "test-key", post=post, sleep=sleep)


def test_groq_request_and_response():
    post = FakePost(Response(200, BODY))
    out = groq(post).transcribe(np.zeros(SAMPLE_RATE, dtype=np.float32), language="ar", prompt="TraceMate")
    call = post.calls[0]
    assert call["url"].endswith("/audio/transcriptions")
    assert call["headers"]["Authorization"] == "Bearer test-key"
    name, data, mime = call["files"]["file"]
    assert data.startswith(b"fLaC") and mime == "audio/flac"
    fields = dict(call["data"])
    assert fields["model"] == "whisper-large-v3" and fields["language"] == "ar" and fields["prompt"] == "TraceMate"
    assert fields["response_format"] == "verbose_json"
    assert [s.text for s in out.segments] == ["هنخلص بكرة", "the deadline"]
    assert [w.text for w in out.segments[0].words] == ["هنخلص", "بكرة"]
    assert out.language == "arabic" and out.model == "groq:whisper-large-v3"


def test_groq_omits_language_and_prompt_when_not_given():
    post = FakePost(Response(200, BODY))
    groq(post).transcribe(np.zeros(100, dtype=np.float32), language=None, prompt=None)
    keys = [k for k, _ in post.calls[0]["data"]]
    assert "language" not in keys and "prompt" not in keys


def test_groq_waits_on_a_short_rate_limit():
    waited = []
    post = FakePost(Response(429, headers={"retry-after": "3"}), Response(200, BODY))
    groq(post, sleep=waited.append).transcribe(np.zeros(100, dtype=np.float32), language="ar", prompt=None)
    assert waited == [3.0] and len(post.calls) == 2


@pytest.mark.parametrize(
    ("response", "retry_after", "provider_wide"),
    [
        (Response(429, headers={"retry-after": "120"}), 120, False),
        (Response(401, text="invalid key"), 3600, True),
        (Response(404, text="The model does not exist"), 86400, False),
        (Response(503), 30, False),
        (ConnectionError("offline"), 30, False),
    ],
)
def test_groq_failures_become_engine_unavailable(response, retry_after, provider_wide):
    with pytest.raises(EngineUnavailable) as err:
        groq(FakePost(response)).transcribe(np.zeros(100, dtype=np.float32), language="ar", prompt=None)
    assert err.value.retry_after == retry_after
    assert err.value.provider_wide is provider_wide
    assert "test-key" not in str(err.value)


def test_build_engines_skips_groq_without_a_key():
    env = {"TM_SPEECH_ENGINES": "groq:whisper-large-v3,local:small"}
    assert [e.name for e in build_engines(env=env)] == ["local:small"]
    env["GROQ_API_KEY"] = "k"
    assert [e.name for e in build_engines(env=env)] == ["groq:whisper-large-v3", "local:small"]
    assert build_engines("local", {"TM_LOCAL_MODELS": "medium,small"})[0].candidates == ("medium", "small")
    with pytest.raises(ValueError, match="no usable"):
        build_engines("groq:whisper-large-v3", {})
    with pytest.raises(ValueError, match="unknown"):
        build_engines("openai:whisper-1", {})


def test_env_file_does_not_override(tmp_path):
    file = tmp_path / ".env"
    file.write_text("# comment\nGROQ_API_KEY='from-file'\nexport TM_VAD=energy\nBROKEN\n", encoding="utf-8")
    env = {"TM_VAD": "silero"}
    assert load_env_file(file, env)
    assert env == {"TM_VAD": "silero", "GROQ_API_KEY": "from-file"}
    assert not load_env_file(tmp_path / "missing.env", env)


def test_cli_transcribes_files_with_the_placeholder_engine(tmp_path, capsys):
    audio = synthetic_track([("silence", 1), ("speech", 2), ("silence", 2), ("speech", 1), ("silence", 1)])
    wav = tmp_path / "meeting one.wav"
    sf.write(wav, audio, SAMPLE_RATE)
    out = tmp_path / "runs" / "placeholder"
    code = main(
        [
            "--env-file",
            str(tmp_path / "none.env"),
            "transcribe",
            str(wav),
            "--out",
            str(out),
            "--engines",
            "placeholder",
            "--vad",
            "energy",
        ]
    )
    assert code == 0
    printed = capsys.readouterr().out
    assert "1 windows" in printed and "placeholder x1" in printed
    assert (out / "meeting one.txt").read_text(encoding="utf-8").startswith("[speech ")
    data = json.loads((out / "meeting one.json").read_text(encoding="utf-8"))
    assert data["regions"] == 2 and data["vad"] == "energy" and data["language_mode"] == "ar"
    assert data["segments"][0]["start_s"] == pytest.approx(0.75, abs=0.1)


def test_cli_reports_unreadable_files(tmp_path, capsys):
    bad = tmp_path / "bad.flac"
    bad.write_bytes(b"not audio")
    args = ["--out", str(tmp_path), "--engines", "placeholder", "--vad", "energy"]
    code = main(["--env-file", "x", "transcribe", str(bad), *args])
    assert code == 1
    assert "bad.flac: failed" in capsys.readouterr().out
