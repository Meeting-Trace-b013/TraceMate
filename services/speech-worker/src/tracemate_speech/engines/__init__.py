"""Swappable speech-to-text engines. Every engine implements the Transcriber protocol."""

from .base import EngineResult, EngineSegment, EngineUnavailable, LanguageDetector, Transcriber, Word

__all__ = ["EngineResult", "EngineSegment", "EngineUnavailable", "LanguageDetector", "Transcriber", "Word"]
