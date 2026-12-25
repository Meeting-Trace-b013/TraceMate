import pytest
import requests

from tracemate_extraction import config
from tracemate_extraction.llm import (
    AllModelsUnavailable,
    ModelChain,
    ModelUnavailable,
    OpenAICompatibleChat,
    ScriptedChat,
    parse_json,
)

KEY = "gsk_test_secret_value"


class Response:
    def __init__(self, status=200, content='{"items": []}', headers=None, text="", model=None, body=None):
        self.status_code = status
        self._content = content
        self.headers = headers or {}
        self.text = text
        self._model = model
        self._body = body

    def json(self):
        if self._body is not None:
            return self._body
        reply = {"choices": [{"message": {"content": self._content}}]}
        return reply | ({"model": self._model} if self._model else {})


def client(responses, **kwargs):
    calls, sleeps = [], []
    queue = list(responses)

    def post(url, headers, json, timeout):
        calls.append({"url": url, "headers": headers, "json": json})
        reply = queue.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return reply

    chat = OpenAICompatibleChat("groq", "openai/gpt-oss-120b", KEY, post=post, sleep=sleeps.append, **kwargs)
    return chat, calls, sleeps


def test_parse_json_accepts_fences_and_surrounding_text():
    assert parse_json('```json\n{"items": [1]}\n```') == {"items": [1]}
    assert parse_json('Here you go: {"items": []} thanks') == {"items": []}
    for bad in ("", "no json", "[1, 2]", "{bad json}"):
        with pytest.raises(ValueError):
            parse_json(bad)


def test_request_is_openai_compatible_json_mode():
    chat, calls, _ = client([Response(content='{"items": [{"type": "task"}]}')])
    assert chat.chat_json("system", "user") == {"items": [{"type": "task"}]}
    sent = calls[0]
    assert sent["url"] == "https://api.groq.com/openai/v1/chat/completions"
    assert sent["headers"] == {"Authorization": f"Bearer {KEY}"}
    assert sent["json"]["response_format"] == {"type": "json_object"}
    assert sent["json"]["temperature"] == 0
    assert [m["role"] for m in sent["json"]["messages"]] == ["system", "user"]


def test_short_rate_limit_is_waited_out_and_long_one_is_reported():
    chat, calls, sleeps = client([Response(429, headers={"retry-after": "7"}), Response()])
    assert chat.chat_json("s", "u") == {"items": []}
    assert sleeps == [7.0]
    chat, _, _ = client([Response(429, headers={"retry-after": "2m30s"})])
    with pytest.raises(ModelUnavailable) as e:
        chat.chat_json("s", "u")
    assert e.value.retry_after == 150.0
    assert not e.value.provider_wide


def test_rejected_key_is_provider_wide_and_never_shown():
    chat, _, _ = client([Response(401, text=f"invalid key {KEY}")])
    with pytest.raises(ModelUnavailable) as e:
        chat.chat_json("s", "u")
    assert e.value.provider_wide
    assert KEY not in str(e.value)


def test_provider_error_reasons_are_shown_without_the_key():
    body = [{"error": {"message": f"This model is no longer available to new users. key={KEY}"}}]
    chat, _, _ = client([Response(404, text="model", body=body)])
    with pytest.raises(ModelUnavailable) as e:
        chat.chat_json("s", "u")
    assert "no longer available to new users" in str(e.value)
    assert KEY not in str(e.value)


def test_the_model_that_answered_an_alias_is_recorded():
    chat, _, _ = client([Response(model="models/gemini-3.8-flash")])
    chain = ModelChain([chat])
    assert chain.chat_json("s", "u").model == "groq:gemini-3.8-flash"


def test_retired_model_server_errors_and_network_errors():
    chat, _, _ = client([Response(404, text="The model does not exist")])
    with pytest.raises(ModelUnavailable, match="model not available"):
        chat.chat_json("s", "u")
    chat, _, sleeps = client([Response(503), Response()])
    assert chat.chat_json("s", "u") == {"items": []}
    chat, _, sleeps = client([Response(503, body={"error": {"message": "The model is overloaded."}})] * 3)
    with pytest.raises(ModelUnavailable, match="provider error \\(503\\): The model is overloaded") as e:
        chat.chat_json("s", "u")
    assert (sleeps, e.value.retry_after) == ([5.0, 10.0], 60.0)
    chat, _, _ = client([requests.ConnectionError(KEY)] * 3)
    with pytest.raises(ModelUnavailable) as e:
        chat.chat_json("s", "u")
    assert KEY not in str(e.value)


def test_invalid_json_is_asked_again_once():
    chat, calls, _ = client([Response(content="sorry, here it is: items"), Response(content='{"items": []}')])
    assert chat.chat_json("s", "u") == {"items": []}
    assert calls[1]["json"]["messages"][-1]["content"].startswith("That was not valid JSON")
    chat, _, _ = client([Response(content="nope"), Response(content="still nope")])
    with pytest.raises(ModelUnavailable, match="no valid JSON"):
        chat.chat_json("s", "u")


def test_chain_falls_back_and_cools_down():
    now = [0.0]
    first = ScriptedChat([ModelUnavailable("rate limited", 600)], "groq:a")
    second = ScriptedChat([{"items": [1]}, {"items": [2]}], "groq:b")
    chain = ModelChain([first, second], clock=lambda: now[0])
    assert chain.chat_json("s", "u").model == "groq:b"
    assert chain.chat_json("s", "u").data == {"items": [2]}
    assert len(first.calls) == 1  # still cooling down, not asked again


def test_rejected_key_skips_every_model_of_the_provider():
    a = ScriptedChat([ModelUnavailable("key rejected", 86400, provider_wide=True)], "groq:a")
    b = ScriptedChat([{"items": []}], "groq:b")
    c = ScriptedChat([{"items": ["gemini"]}], "gemini:c")
    reply = ModelChain([a, b, c]).chat_json("s", "u")
    assert (reply.model, b.calls) == ("gemini:c", [])


def test_cooldown_starts_when_a_slow_request_fails():
    now = [0.0]

    class Slow(ScriptedChat):
        def chat_json(self, system, user):
            now[0] += 50  # the provider took 50 s to fail
            return super().chat_json(system, user)

    chain = ModelChain([Slow([ModelUnavailable("overloaded", 60)], "gemini:a")], clock=lambda: now[0])
    with pytest.raises(AllModelsUnavailable) as e:
        chain.chat_json("s", "u")
    assert e.value.retry_after == 60


def test_chain_reports_the_shortest_wait_when_every_model_is_unavailable():
    now = [100.0]
    chain = ModelChain(
        [ScriptedChat([ModelUnavailable("x", 40)], "groq:a"), ScriptedChat([ModelUnavailable("y", 90)], "gemini:b")],
        clock=lambda: now[0],
    )
    with pytest.raises(AllModelsUnavailable) as e:
        chain.chat_json("s", "u")
    assert e.value.retry_after == 40
    assert len(e.value.reasons) == 2
    with pytest.raises(ValueError):
        ModelChain([])


def test_build_chain_follows_the_architecture_order_and_skips_missing_keys(caplog):
    chain = config.build_chain(env={"GROQ_API_KEY": KEY})
    assert chain.names[0] == "groq:openai/gpt-oss-120b"
    assert all(n.startswith("groq:") for n in chain.names)
    assert "GEMINI_API_KEY is not set" in caplog.text
    both = config.build_chain(env={"GROQ_API_KEY": KEY, "GEMINI_API_KEY": "g", "TM_LLM_OLLAMA": "1"})
    assert both.names[-4:] == [
        "gemini:gemini-2.5-flash",
        "gemini:gemini-flash-latest",
        "gemini:gemini-flash-lite-latest",
        "ollama:qwen2.5:7b",
    ]
    assert KEY not in caplog.text


def test_build_chain_specs_and_errors():
    chain = config.build_chain("ollama:qwen2.5:7b", env={"OLLAMA_BASE_URL": "http://box:11434/v1"})
    assert chain.names == ["ollama:qwen2.5:7b"]
    assert chain.models[0]._url == "http://box:11434/v1/chat/completions"
    with pytest.raises(ValueError, match="unknown model spec"):
        config.build_chain("openai:gpt-4", env={})
    with pytest.raises(ValueError, match="no extraction model"):
        config.build_chain(env={})


def test_env_file_fills_missing_and_empty_variables(tmp_path):
    file = tmp_path / ".env"
    file.write_text("# comment\nGROQ_API_KEY='abc'\nexport GEMINI_API_KEY=def\nTM_LLM_OLLAMA=1\nbroken\n", "utf-8")
    env = {"GROQ_API_KEY": "", "TM_LLM_OLLAMA": "0"}
    assert config.load_env_file(file, env)
    assert env == {"GROQ_API_KEY": "abc", "GEMINI_API_KEY": "def", "TM_LLM_OLLAMA": "0"}
    assert not config.load_env_file(tmp_path / "missing.env", {})
    assert config.env_file_checked == (tmp_path / "missing.env", False)


@pytest.mark.parametrize("retired", ["groq:llama-3.3-70b-versatile", "groq:qwen/qwen3-32b"])
def test_the_default_chain_has_no_retired_model(retired):
    assert retired not in config.DEFAULT_CHAIN.split(",")
