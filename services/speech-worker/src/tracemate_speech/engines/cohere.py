"""Cohere Transcribe (Task 3.1, ADR 032).

POST {base}/audio/transcriptions with multipart fields model, language and file. The answer is
JSON with the field ``text``. The default model (cohere-transcribe-2.0) and the Arabic model
(cohere-transcribe-arabic-07-2026) need a language code and take no prompt. Cohere has no segment
times, so this engine declares ``timestamps = False`` and ``prompts = False``: the stage sends it
chunks of neighbouring speech regions (stage.py). Transcribe 2 models are asked for word times
(``verbose_json``), which place each line and split it at a silence. Older models have none.
Noise output (markers, emoji, one letter repeated) is removed by guards.clean_text_only.
"""

from __future__ import annotations

import time
from collections.abc import Callable

import numpy as np

from ..audio import SAMPLE_RATE, encode_flac
from ..guards import clean_text_only
from .base import EngineResult, EngineSegment, EngineUnavailable, Word

DEFAULT_BASE_URL = "https://api.cohere.com/v2"
DEFAULT_MODEL = "cohere-transcribe-2.0"  # best measured model (Task 2.17, ADR 032)
# Cohere documents word times for Transcribe 2 and newer, and none for these.
MODELS_WITHOUT_WORDS = frozenset({"cohere-transcribe-03-2026", "cohere-transcribe-arabic-07-2026"})
LANGUAGES = ("ar", "en")
MAX_FILE_BYTES = 25 * 1024 * 1024  # Cohere's documented limit per request
SHORT_WAIT_S = 20.0
DEFAULT_RATE_WAIT_S = 15.0  # trial keys allow 20 requests a minute; a 429 without Retry-After waits this long
# A network error or a 5xx answer resends the same chunk after these waits, so one dropped connection
# does not move the whole window to the next engine (seen on a real meeting in Task 3.12).
BUSY_WAITS_S = (5.0, 15.0)


class CohereTranscribe:
    provider = "cohere"
    timestamps = False  # no segment times: the stage sends chunks of speech regions (stage.plan_chunks)
    prompts = False  # no prompt or vocabulary field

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
            raise ValueError("COHERE_API_KEY is not set")
        self.model = model
        self.name = f"cohere:{model}"
        self.words = model not in MODELS_WITHOUT_WORDS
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
        # The API requires a language. Mixed Arabic/English speech is sent as Arabic.
        lang = language if language in LANGUAGES else "ar"
        flac = encode_flac(audio)
        if len(flac) > MAX_FILE_BYTES:
            raise EngineUnavailable("audio window too large for Cohere", retry_after=3600)
        data = [("model", self.model), ("language", lang)]
        if self.words:
            data += [("response_format", "verbose_json"), ("timestamp_granularities[]", "word")]
        if temperature:
            data.append(("temperature", str(temperature)))
        body = self._send(flac, data)
        text = clean_text_only(str(body.get("text") or ""))
        seconds = len(audio) / SAMPLE_RATE
        segments = (EngineSegment(0.0, seconds, text, words=_word_times(body)),) if text else ()
        return EngineResult(segments=segments, language=lang, model=self.name)

    def _send(self, flac: bytes, data: list[tuple[str, str]]) -> dict:
        rate_retries = 0
        busy_retries = 0
        while True:
            try:
                res = self._post(
                    self._url,
                    headers={"Authorization": f"Bearer {self._key}"},
                    files={"file": ("audio.flac", flac, "audio/flac")},
                    data=data,
                    timeout=self._timeout,
                )
            except Exception as e:  # network failure of any HTTP client
                if busy_retries < len(BUSY_WAITS_S):
                    self._sleep(BUSY_WAITS_S[busy_retries])
                    busy_retries += 1
                    continue
                raise EngineUnavailable(f"network error ({type(e).__name__})", retry_after=30) from e
            status = res.status_code
            if status == 200:
                return res.json()
            text = (res.text or "")[:200]
            if status == 429:
                wait = _retry_after(res.headers)
                if wait <= SHORT_WAIT_S and rate_retries < 2:
                    self._sleep(wait)
                    rate_retries += 1
                    continue
                raise EngineUnavailable("rate limit reached", retry_after=wait)
            if status in (401, 403, 498):
                raise EngineUnavailable(f"Cohere refused the key ({status})", retry_after=3600, provider_wide=True)
            if status in (400, 404, 422) and "model" in text.lower():
                raise EngineUnavailable(f"model {self.model} not available", retry_after=24 * 3600)
            if status == 413:
                raise EngineUnavailable("audio window too large for Cohere", retry_after=3600)
            if status >= 500:
                if busy_retries < len(BUSY_WAITS_S):
                    self._sleep(BUSY_WAITS_S[busy_retries])
                    busy_retries += 1
                    continue
                raise EngineUnavailable(f"Cohere server error {status}", retry_after=30)
            raise EngineUnavailable(f"Cohere error {status}", retry_after=60)


def _word_times(body: dict) -> tuple[Word, ...]:
    """The answer's words with their times, without the noise clean_text_only removes from the text.
    Empty when any entry is unusable: the text could then be cut in the wrong place."""
    words = []
    for entry in body.get("words") or []:
        try:
            text, start, end = str(entry["word"]), float(entry["start"]), float(entry["end"])
        except (KeyError, TypeError, ValueError):
            return ()
        if not 0 <= start <= end or (words and start < words[-1].start_s):
            return ()
        if text := clean_text_only(text):
            words.append(Word(text, start, end))
    return tuple(words)


def _retry_after(headers) -> float:
    try:
        return float((headers or {}).get("retry-after") or DEFAULT_RATE_WAIT_S)
    except (TypeError, ValueError):
        return DEFAULT_RATE_WAIT_S
