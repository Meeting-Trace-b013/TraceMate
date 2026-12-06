import numpy as np

from tracemate_speech.audio import SAMPLE_RATE
from tracemate_speech.engines.base import EngineResult, EngineSegment, Word


def synthetic_track(layout: list[tuple[str, float]], seed: int = 1) -> np.ndarray:
    """('speech'|'silence', seconds) blocks. 'speech' is loud noise, enough for the energy VAD."""
    rng = np.random.default_rng(seed)
    parts = []
    for kind, seconds in layout:
        n = int(seconds * SAMPLE_RATE)
        level = 0.3 if kind == "speech" else 0.0005
        parts.append((rng.standard_normal(n) * level).astype(np.float32))
    return np.concatenate(parts)


def result(*segments: tuple[float, float, str], language: str | None = "ar", model: str = "", **kw) -> EngineResult:
    return EngineResult(
        segments=tuple(
            EngineSegment(
                a,
                b,
                text,
                avg_logprob=kw.get("avg_logprob", -0.1),
                no_speech_prob=kw.get("no_speech_prob", 0.01),
                compression_ratio=kw.get("compression_ratio"),
                words=tuple(Word(w, a, b) for w in text.split()[:1]),
            )
            for a, b, text in segments
        ),
        language=language,
        model=model,
    )


class FixedVad:
    name = "fixed"

    def __init__(self, regions):
        self._regions = regions

    def regions(self, audio):
        return list(self._regions)
