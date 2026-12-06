"""Deterministic engines for tests and pipeline checks (no model, no network)."""

from __future__ import annotations

from collections.abc import Callable

import numpy as np

from ..audio import SAMPLE_RATE
from .base import EngineResult, EngineSegment, EngineUnavailable


class PlaceholderTranscriber:
    """Marks where speech was found: "[speech 3.2s]". Useful to test a pipeline end to end."""

    name = "placeholder"
    provider = "placeholder"

    def transcribe(
        self, audio: np.ndarray, *, language: str | None, prompt: str | None, temperature: float = 0.0
    ) -> EngineResult:
        seconds = len(audio) / SAMPLE_RATE
        segment = EngineSegment(0.0, seconds, f"[speech {seconds:.1f}s]", avg_logprob=0.0, no_speech_prob=0.0)
        return EngineResult(segments=(segment,), language=language, model=self.name)


class ScriptedTranscriber:
    """Returns answers from a script; records every call. The deterministic worker adapter
    named in the test strategy.

    respond(call_number, audio, language, prompt, temperature) returns an EngineResult or raises
    EngineUnavailable.
    """

    def __init__(self, name: str, respond: Callable[..., EngineResult], provider: str | None = None) -> None:
        self.name = name
        self.provider = provider or name.split(":", 1)[0]
        self._respond = respond
        self.calls: list[dict] = []

    def transcribe(
        self, audio: np.ndarray, *, language: str | None, prompt: str | None, temperature: float = 0.0
    ) -> EngineResult:
        call = {"seconds": len(audio) / SAMPLE_RATE, "language": language, "prompt": prompt, "temperature": temperature}
        self.calls.append(call)
        return self._respond(len(self.calls), audio, language, prompt, temperature)


def always_unavailable(message: str = "down", retry_after: float = 60.0, provider_wide: bool = False):
    def respond(*_args):
        raise EngineUnavailable(message, retry_after=retry_after, provider_wide=provider_wide)

    return respond
