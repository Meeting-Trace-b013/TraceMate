"""The speech engine interface.

An engine receives one window of 16 kHz mono audio and returns segments whose times are
relative to that window. Windowing, fallbacks, guards and mapping back to the track
timeline live in the stage (stage.py), so engines stay small and interchangeable.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Protocol

import numpy as np


@dataclass(frozen=True)
class Word:
    text: str
    start_s: float
    end_s: float


@dataclass(frozen=True)
class EngineSegment:
    start_s: float
    end_s: float
    text: str
    avg_logprob: float | None = None
    no_speech_prob: float | None = None
    compression_ratio: float | None = None
    words: tuple[Word, ...] = ()


@dataclass(frozen=True)
class EngineResult:
    segments: tuple[EngineSegment, ...]
    language: str | None = None  # language the engine used or detected
    model: str = ""  # exact model that produced the result
    extra: dict = field(default_factory=dict)


class EngineUnavailable(Exception):
    """The engine cannot serve this request now. The stage moves to the next engine.

    retry_after: seconds before this engine is tried again.
    provider_wide: the same failure applies to every engine of this provider (e.g. a bad key).
    """

    def __init__(self, message: str, retry_after: float = 60.0, provider_wide: bool = False) -> None:
        super().__init__(message)
        self.retry_after = retry_after
        self.provider_wide = provider_wide


class Transcriber(Protocol):
    """Optional class attributes, read with getattr and True when missing:
    timestamps: False when the engine returns no segment times; the stage then sends short chunks
        of neighbouring speech regions (ADR 032).
    words: only read when timestamps is False, and False when missing. True when the answer has a
        time for every word, so a chunk may hold a long silence and its line is split there.
    prompts: False when the engine takes no prompt; the stage then never sends one."""

    name: str  # e.g. "groq:whisper-large-v3"
    provider: str  # e.g. "groq", "local", "cohere"

    def transcribe(
        self, audio: np.ndarray, *, language: str | None, prompt: str | None, temperature: float = 0.0
    ) -> EngineResult: ...


class LanguageDetector(Protocol):
    def language_probabilities(self, audio: np.ndarray) -> list[tuple[str, float]]: ...
