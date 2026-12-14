"""Google Gemini as a speech engine (Task 3.1, ADR 033). Optional; not in the default chain.

POST {base}/models/<model>:generateContent with header x-goog-api-key. The body carries one user
turn: a fixed transcription instruction plus the audio as inline base64 (16 kHz mono FLAC). The
answer is plain text in candidates[0].content.parts[].text: no timestamps, no speakers, no
confidence. So this engine declares ``timestamps = False`` and ``prompts = False``: the stage sends
it chunks of neighbouring speech regions of at most 30 s (stage.plan_chunks), gives each line its
chunk's times, and never sends the Whisper-style prompt. Noise output is removed by
guards.clean_text_only, and a line repeated back to back in one answer is kept once.
"""

from __future__ import annotations

import base64
import re
import time
from collections.abc import Callable

import numpy as np

from ..audio import SAMPLE_RATE, encode_flac
from ..guards import clean_text_only
from .base import EngineResult, EngineSegment, EngineUnavailable

DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"
DEFAULT_MODEL = "gemini-3.8-flash"
LANGUAGES = ("ar", "en")
# Google's limit for a request with inline audio is about 20 MB in total. Base64 adds a third, so a
# chunk's FLAC must stay well under it. A 30 s chunk is about 1 MB, so chunks never come close.
MAX_INLINE_BYTES = 14 * 1024 * 1024
SHORT_WAIT_S = 20.0
DEFAULT_RATE_WAIT_S = 15.0
# A busy model answers 500/503/504 or does not answer in time. Such a chunk is sent again after
# these waits, so one flaky request does not restart the whole window in the stage.
BUSY_WAITS_S = (5.0, 15.0, 30.0)
BUSY_STATUSES = (500, 503, 504)

INSTRUCTION = {
    "ar": (
        "Transcribe this audio word for word. The speech is Egyptian Arabic mixed with English. "
        "Write Arabic words in Arabic script and English words in Latin letters, as spoken. "
        "Do not translate, correct, summarize or add anything. Write one sentence per line. "
        "If there is no speech, return nothing."
    ),
    "en": (
        "Transcribe this audio word for word. The speech is English and may contain Arabic words. "
        "Write English words in Latin letters and Arabic words in Arabic script, as spoken. "
        "Do not translate, correct, summarize or add anything. Write one sentence per line. "
        "If there is no speech, return nothing."
    ),
}


class GeminiTranscribe:
    provider = "gemini"
    timestamps = False  # text only: the stage sends chunks of speech regions (stage.plan_chunks)
    prompts = False  # the instruction is fixed here; the Whisper style prompt and vocabulary are not sent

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
            raise ValueError("GEMINI_API_KEY is not set")
        self.model = model
        self.name = f"gemini:{model}"
        self._key = api_key
        self._url = f"{base_url.rstrip('/')}/models/{model}:generateContent"
        self._sleep = sleep
        self._timeout = timeout_s
        if post is None:
            import requests

            post = requests.post
        self._post = post

    def transcribe(
        self, audio: np.ndarray, *, language: str | None, prompt: str | None, temperature: float = 0.0
    ) -> EngineResult:
        # Mixed Arabic/English speech gets the Arabic instruction, which asks for both scripts.
        # Temperature is never sent: the model's default is kept (lower values can make it loop).
        lang = language if language in LANGUAGES else "ar"
        flac = encode_flac(audio)
        if len(flac) > MAX_INLINE_BYTES:
            raise EngineUnavailable("audio window too large for Gemini inline audio", retry_after=3600)
        body = {
            "contents": [
                {
                    "role": "user",
                    "parts": [
                        {"text": INSTRUCTION[lang]},
                        {"inline_data": {"mime_type": "audio/flac", "data": base64.b64encode(flac).decode("ascii")}},
                    ],
                }
            ]
        }
        answer = self._send(body)
        text = _clean(_answer_text(answer))
        seconds = len(audio) / SAMPLE_RATE
        segments = (EngineSegment(0.0, seconds, text),) if text else ()
        return EngineResult(segments=segments, language=lang, model=self.name)

    def _send(self, body: dict) -> dict:
        rate_tries = 0
        busy_tries = 0
        while True:
            try:
                res = self._post(
                    self._url,
                    headers={"x-goog-api-key": self._key, "Content-Type": "application/json"},
                    json=body,
                    timeout=self._timeout,
                )
            except Exception as e:  # network failure of any HTTP client
                if _is_timeout(e) and busy_tries < len(BUSY_WAITS_S):
                    self._sleep(BUSY_WAITS_S[busy_tries])
                    busy_tries += 1
                    continue
                raise EngineUnavailable(f"network error ({type(e).__name__})", retry_after=30) from e
            status = res.status_code
            if status == 200:
                return res.json()
            text = (res.text or "")[:300].lower()
            if status == 429:
                wait = _retry_after(res.headers, res.text)
                if wait <= SHORT_WAIT_S and rate_tries < 2:
                    self._sleep(wait)
                    rate_tries += 1
                    continue
                raise EngineUnavailable("rate limit reached", retry_after=wait)
            # Gemini answers a bad key with 400 API_KEY_INVALID, not 401.
            if status in (401, 403) or (status == 400 and ("api key" in text or "api_key" in text)):
                raise EngineUnavailable(f"Gemini refused the key ({status})", retry_after=3600, provider_wide=True)
            if status == 404:
                raise EngineUnavailable(f"model {self.model} not available", retry_after=24 * 3600)
            if status == 413 or (status == 400 and "size" in text):
                raise EngineUnavailable("audio window too large for Gemini inline audio", retry_after=3600)
            if status in BUSY_STATUSES and busy_tries < len(BUSY_WAITS_S):
                self._sleep(BUSY_WAITS_S[busy_tries])
                busy_tries += 1
                continue
            if status >= 500:
                raise EngineUnavailable(f"Gemini server error {status}", retry_after=30)
            raise EngineUnavailable(f"Gemini error {status}", retry_after=60)


def _is_timeout(error: Exception) -> bool:
    """True for a read or connect timeout of any HTTP client (requests.Timeout, TimeoutError, ...)."""
    return isinstance(error, TimeoutError) or "timeout" in type(error).__name__.lower()


def _answer_text(answer: dict) -> str:
    """Text of the first candidate. A blocked prompt has no candidates; a blocked answer
    (finishReason SAFETY, RECITATION, ...) may have no parts. Both count as no text."""
    candidates = answer.get("candidates") or []
    if not candidates:
        return ""
    parts = (candidates[0].get("content") or {}).get("parts") or []
    # Thinking models may return thought summaries as parts marked "thought"; they are not transcript.
    return "".join(str(p.get("text") or "") for p in parts if not p.get("thought"))


def _clean(text: str) -> str:
    """Clean each line and drop empty lines. When the newest lines repeat the block of lines just
    before them (A B A B, or A A), the repeat is dropped: the model was seen to loop this way."""
    kept: list[str] = []
    for raw in text.splitlines():
        line = clean_text_only(raw)
        if not line:
            continue
        kept.append(line)
        for size in range(1, len(kept) // 2 + 1):
            if kept[-size:] == kept[-2 * size : -size]:
                del kept[-size:]
                break
    return " ".join(kept)


def _retry_after(headers, body: str | None) -> float:
    try:
        value = (headers or {}).get("retry-after")
        if value:
            return float(value)
    except (TypeError, ValueError):
        pass
    # The JSON error carries google.rpc.RetryInfo, e.g. "retryDelay": "31s".
    match = re.search(r'"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"', body or "")
    return float(match.group(1)) if match else DEFAULT_RATE_WAIT_S
