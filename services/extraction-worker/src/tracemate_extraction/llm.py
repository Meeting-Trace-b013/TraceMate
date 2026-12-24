"""Chat models behind one OpenAI-compatible JSON interface, with an ordered fallback chain.

Groq, Gemini (OpenAI-compatible endpoint) and a local Ollama all accept the same
/chat/completions request, so one client covers them. Each chain entry is one model:

    groq:openai/gpt-oss-120b -> groq:qwen/qwen3.8-27b -> ... -> gemini:gemini-2.5-flash -> ollama:qwen2.5:7b

A model that is rate-limited for longer than ``max_wait_s``, retired, or failing cools down and
the next one answers. A rejected key (401/403) cools down every model of that provider. A caller can
check each reply: a refused one is asked for once more, then the next model answers. Keys never
appear in errors or logs.
"""

from __future__ import annotations

import json
import logging
import re
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Protocol

import requests

log = logging.getLogger("tracemate.extraction.llm")

BASE_URLS = {
    "groq": "https://api.groq.com/openai/v1",
    "gemini": "https://generativelanguage.googleapis.com/v1beta/openai",
    "ollama": "http://localhost:11434/v1",
}
RETIRED_COOLDOWN_S = 24 * 3600.0


class ModelUnavailable(Exception):
    """The model cannot answer now. ``retry_after`` seconds; ``provider_wide`` for a rejected key."""

    def __init__(self, message: str, retry_after: float = 60.0, provider_wide: bool = False) -> None:
        super().__init__(message)
        self.retry_after = retry_after
        self.provider_wide = provider_wide


class AllModelsUnavailable(Exception):
    def __init__(self, retry_after: float, reasons: list[str]) -> None:
        super().__init__("no extraction model available: " + ("; ".join(reasons) or "all cooling down"))
        self.retry_after = retry_after
        self.reasons = reasons


class ChatModel(Protocol):
    name: str
    provider: str

    def chat_json(self, system: str, user: str) -> dict: ...


def parse_json(text: str) -> dict:
    """The first JSON object in a reply, with or without a ```json fence."""
    text = (text or "").strip()
    fenced = re.search(r"```(?:json)?\s*(\{.*\})\s*```", text, re.S)
    if fenced:
        text = fenced.group(1)
    start, end = text.find("{"), text.rfind("}")
    if start == -1 or end <= start:
        raise ValueError("no JSON object in the reply")
    try:
        data = json.loads(text[start : end + 1])
    except json.JSONDecodeError as e:
        raise ValueError(f"invalid JSON ({e.msg})") from e
    if not isinstance(data, dict):
        raise ValueError("the JSON reply is not an object")
    return data


def _detail(response, key: str) -> str:
    """A short reason from the provider's error body, with the key removed if it was echoed back."""
    try:
        data = response.json()
        err = data[0] if isinstance(data, list) and data else data
        message = (err.get("error") or {}).get("message") if isinstance(err, dict) else None
    except (ValueError, AttributeError, TypeError):
        message = None
    text = " ".join(str(message or getattr(response, "text", "") or "").split())
    if key:
        text = text.replace(key, "[key]")
    return f": {text[:200]}" if text else ""


def _retry_after(response) -> float:
    for header in ("retry-after", "x-ratelimit-reset-requests", "x-ratelimit-reset-tokens"):
        value = response.headers.get(header)
        if not value:
            continue
        match = re.fullmatch(r"(?:(\d+)h)?(?:(\d+)m)?(?:([\d.]+)s?)?", value.strip())
        if match and any(match.groups()):
            h, m, s = (float(g) if g else 0.0 for g in match.groups())
            return h * 3600 + m * 60 + s
    return 60.0


class OpenAICompatibleChat:
    def __init__(
        self,
        provider: str,
        model: str,
        api_key: str = "",
        base_url: str | None = None,
        max_wait_s: float = 30.0,
        max_tokens: int = 8000,
        timeout_s: float = 120.0,
        post: Callable[..., object] = requests.post,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self.provider = provider
        self.model = model
        self.name = f"{provider}:{model}"
        self._key = api_key
        self._url = (base_url or BASE_URLS.get(provider, "")).rstrip("/") + "/chat/completions"
        self.max_wait_s = max_wait_s
        self.max_tokens = max_tokens
        self.timeout_s = timeout_s
        self._post = post
        self._sleep = sleep
        self.served_model = self.name

    def _request(self, messages: list[dict]):
        headers = {"Authorization": f"Bearer {self._key}"} if self._key else {}
        body = {
            "model": self.model,
            "messages": messages,
            "temperature": 0,
            "max_tokens": self.max_tokens,
            "response_format": {"type": "json_object"},
        }
        for attempt in range(3):
            try:
                response = self._post(self._url, headers=headers, json=body, timeout=self.timeout_s)
            except requests.RequestException as e:
                if attempt == 2:
                    raise ModelUnavailable(f"network error ({type(e).__name__})", 60.0) from None
                self._sleep(5.0 * (attempt + 1))
                continue
            status = response.status_code
            if status == 200:
                return response
            if status == 429:
                wait = _retry_after(response)
                if wait > self.max_wait_s or attempt == 2:
                    raise ModelUnavailable(f"rate limited, retry in {wait:.0f} s", wait)
                log.info("%s rate limited, waiting %.0f s", self.name, wait)
                self._sleep(wait)
                continue
            if status in (401, 403):
                raise ModelUnavailable(
                    f"key rejected ({status}){_detail(response, self._key)}", RETIRED_COOLDOWN_S, provider_wide=True
                )
            if status in (400, 404) and "model" in response.text.lower():
                raise ModelUnavailable(
                    f"model not available ({status}){_detail(response, self._key)}", RETIRED_COOLDOWN_S
                )
            if status >= 500:
                # Overloaded or failing provider: retry twice, then let the next model answer for a minute.
                if attempt < 2:
                    self._sleep(5.0 * (attempt + 1))
                    continue
                raise ModelUnavailable(f"provider error ({status}){_detail(response, self._key)}", 60.0)
            raise ModelUnavailable(f"request failed ({status}){_detail(response, self._key)}", 120.0)
        raise ModelUnavailable("request failed", 120.0)  # pragma: no cover

    def chat_json(self, system: str, user: str) -> dict:
        messages = [{"role": "system", "content": system}, {"role": "user", "content": user}]
        for _ in range(2):
            response = self._request(messages)
            try:
                body = response.json()
                content = body["choices"][0]["message"]["content"] or ""
            except (ValueError, KeyError, IndexError, TypeError):
                body, content = {}, ""
            served = body.get("model") if isinstance(body, dict) else None
            # An alias such as gemini-flash-latest names a different model over time: record the one that answered.
            self.served_model = f"{self.provider}:{served.removeprefix('models/')}" if served else self.name
            try:
                return parse_json(content)
            except ValueError as e:
                log.warning("%s returned no valid JSON (%s); asking once more", self.name, e)
                messages = messages[:2] + [
                    {"role": "assistant", "content": content[:6000]},
                    {"role": "user", "content": "That was not valid JSON. Reply again with ONLY the JSON object."},
                ]
        raise ModelUnavailable("no valid JSON after a retry", 300.0)


@dataclass
class ChainReply:
    data: dict
    model: str


class ModelChain:
    """Ask each model in order until one answers. Cooldowns last for the life of the chain."""

    def __init__(self, models: Sequence[ChatModel], clock: Callable[[], float] = time.monotonic) -> None:
        if not models:
            raise ValueError("at least one extraction model is required")
        self.models = list(models)
        self.cooldown: dict[str, float] = {}
        self._clock = clock

    @property
    def names(self) -> list[str]:
        return [m.name for m in self.models]

    def chat_json(self, system: str, user: str, check: Callable[[dict], str | None] | None = None) -> ChainReply:
        """``check`` returns None for a usable reply, or the correction to send with a second request.
        A model whose second reply is refused too is passed over for this call only, without a cooldown."""
        reasons: list[str] = []
        for model in self.models:
            now = self._clock()
            if now < self.cooldown.get(model.name, 0.0):
                continue
            try:
                data = model.chat_json(system, user)
                correction = check(data) if check else None
                if correction:
                    log.warning("%s gave a reply that failed its check; asking once more", model.name)
                    data = model.chat_json(system, f"{user}\n\n{correction}")
                    if check(data):
                        log.warning("%s failed the check again; trying the next model", model.name)
                        reasons.append(f"{model.name}: the reply failed its check twice")
                        continue
                return ChainReply(data, getattr(model, "served_model", model.name))
            except ModelUnavailable as e:
                log.warning("%s unavailable: %s", model.name, e)
                reasons.append(f"{model.name}: {e}")
                targets = [m for m in self.models if m.provider == model.provider] if e.provider_wide else [model]
                until = self._clock() + e.retry_after  # from the failure: a slow request must not shorten the wait
                for target in targets:
                    self.cooldown[target.name] = max(self.cooldown.get(target.name, 0.0), until)
        waits = [t - self._clock() for t in self.cooldown.values()]
        raise AllModelsUnavailable(max(1.0, min(waits, default=60.0)), reasons)


class ScriptedChat:
    """Returns prepared replies in order (tests and offline examples). No network."""

    def __init__(self, replies: Sequence[dict | Exception], name: str = "scripted") -> None:
        self.replies = list(replies)
        self.name = name
        self.provider = name.partition(":")[0]
        self.calls: list[tuple[str, str]] = []

    def chat_json(self, system: str, user: str) -> dict:
        self.calls.append((system, user))
        if not self.replies:
            raise ModelUnavailable("no scripted reply left", 60.0)
        reply = self.replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return reply
