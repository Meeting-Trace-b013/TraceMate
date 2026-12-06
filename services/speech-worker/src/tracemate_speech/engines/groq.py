"""Whisper on Groq's OpenAI-compatible transcription API (free tier)."""

from __future__ import annotations

import time
from collections.abc import Callable

import numpy as np

from ..audio import encode_flac
from .base import EngineResult, EngineSegment, EngineUnavailable, Word

DEFAULT_BASE_URL = "https://api.groq.com/openai/v1"
SHORT_WAIT_S = 20.0


class GroqWhisper:
    provider = "groq"

    def __init__(
        self,
        model: str,
        api_key: str,
        base_url: str = DEFAULT_BASE_URL,
        post: Callable | None = None,
        sleep: Callable[[float], None] = time.sleep,
        timeout_s: float = 300.0,
    ) -> None:
        if not api_key:
            raise ValueError("GROQ_API_KEY is not set")
        self.model = model
        self.name = f"groq:{model}"
        self._key = api_key
        self._url = base_url.rstrip("/") + "/audio/transcriptions"
        self._sleep = sleep
        self._timeout = timeout_s
        if post is None:
            import requests

            post = requests.post
        self._post = post

    def transcribe(
        self, audio: np.ndarray, *, language: str | None, prompt: str | None, temperature: float = 0.0
    ) -> EngineResult:
        flac = encode_flac(audio)
        data = [
            ("model", self.model),
            ("response_format", "verbose_json"),
            ("temperature", str(temperature)),
            ("timestamp_granularities[]", "segment"),
            ("timestamp_granularities[]", "word"),
        ]
        if language:
            data.append(("language", language))
        if prompt:
            data.append(("prompt", prompt))
        body = self._send(flac, data)
        return parse_verbose_json(body, self.name)

    def _send(self, flac: bytes, data: list[tuple[str, str]]) -> dict:
        for attempt in range(3):
            try:
                res = self._post(
                    self._url,
                    headers={"Authorization": f"Bearer {self._key}"},
                    files={"file": ("audio.flac", flac, "audio/flac")},
                    data=data,
                    timeout=self._timeout,
                )
            except Exception as e:  # network failure of any HTTP client
                raise EngineUnavailable(f"network error ({type(e).__name__})", retry_after=30) from e
            status = res.status_code
            if status == 200:
                return res.json()
            text = (res.text or "")[:200]
            if status == 429:
                wait = _retry_after(res.headers)
                if wait <= SHORT_WAIT_S and attempt < 2:
                    self._sleep(wait)
                    continue
                raise EngineUnavailable("rate limit reached", retry_after=wait)
            if status in (401, 403):
                raise EngineUnavailable(f"Groq refused the key ({status})", retry_after=3600, provider_wide=True)
            if status in (400, 404) and "model" in text.lower():
                raise EngineUnavailable(f"model {self.model} not available", retry_after=24 * 3600)
            if status == 413:
                raise EngineUnavailable("audio window too large for Groq", retry_after=3600)
            if status >= 500:
                raise EngineUnavailable(f"Groq server error {status}", retry_after=30)
            raise EngineUnavailable(f"Groq error {status}", retry_after=60)
        raise EngineUnavailable("rate limit reached", retry_after=30)


def _retry_after(headers) -> float:
    try:
        return float((headers or {}).get("retry-after") or 30)
    except (TypeError, ValueError):
        return 30.0


def parse_verbose_json(body: dict, model: str) -> EngineResult:
    words = body.get("words") or []
    segments = []
    for s in body.get("segments") or []:
        start, end = float(s.get("start", 0.0)), float(s.get("end", 0.0))
        seg_words = tuple(
            Word(str(w.get("word", "")).strip(), float(w["start"]), float(w["end"]))
            for w in words
            if start <= float(w.get("start", -1)) < end
        )
        segments.append(
            EngineSegment(
                start_s=start,
                end_s=end,
                text=str(s.get("text") or "").strip(),
                avg_logprob=s.get("avg_logprob"),
                no_speech_prob=s.get("no_speech_prob"),
                compression_ratio=s.get("compression_ratio"),
                words=seg_words,
            )
        )
    return EngineResult(segments=tuple(segments), language=body.get("language"), model=model)
