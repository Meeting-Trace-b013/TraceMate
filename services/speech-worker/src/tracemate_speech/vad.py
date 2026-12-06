"""Voice activity detection: find the parts of a track that contain speech.

SileroVad (via faster-whisper, local extra) is the specified detector. EnergyVad is a
dependency-free fallback so a missing install degrades accuracy, not availability.
Regions are (start_sample, end_sample) at 16 kHz on the unaltered track timeline.
"""

from __future__ import annotations

import logging
from typing import Protocol

import numpy as np

from .audio import SAMPLE_RATE

log = logging.getLogger("tracemate.speech.vad")

Region = tuple[int, int]

# Values carried over from the TraceMate prototype.
MIN_SILENCE_MS = 600
SPEECH_PAD_MS = 250
MAX_REGION_S = 25


class Vad(Protocol):
    name: str

    def regions(self, audio: np.ndarray) -> list[Region]: ...


class SileroVad:
    name = "silero"

    def __init__(self) -> None:
        from faster_whisper.vad import VadOptions, get_speech_timestamps  # raises ImportError if absent

        self._get = get_speech_timestamps
        self._options = VadOptions(
            min_silence_duration_ms=MIN_SILENCE_MS, speech_pad_ms=SPEECH_PAD_MS, max_speech_duration_s=MAX_REGION_S
        )

    def regions(self, audio: np.ndarray) -> list[Region]:
        if not len(audio):
            return []
        return [(int(r["start"]), int(r["end"])) for r in self._get(audio, self._options)]


class EnergyVad:
    """Frame energy above an adaptive threshold. Less accurate than Silero on noise and music."""

    name = "energy"

    def __init__(self, frame_ms: int = 30, threshold_db: float = 12.0, floor: float = 1e-3) -> None:
        self.frame = SAMPLE_RATE * frame_ms // 1000
        self.threshold_db = threshold_db
        self.floor = floor

    def regions(self, audio: np.ndarray) -> list[Region]:
        n = len(audio) // self.frame
        if n == 0:
            return []
        frames = audio[: n * self.frame].reshape(n, self.frame).astype(np.float64)
        energy = np.sqrt(np.mean(frames**2, axis=1))
        noise = max(float(np.percentile(energy, 10)), 1e-6)
        loud = float(np.percentile(energy, 95))
        # Above the noise floor, but never above a tenth of the loud frames: a track that is
        # almost all speech has a "noise" percentile that is really speech.
        threshold = max(min(noise * 10 ** (self.threshold_db / 20), loud * 0.1), self.floor)
        active = energy > threshold
        raw: list[Region] = []
        start = None
        for i, on in enumerate(active):
            if on and start is None:
                start = i
            elif not on and start is not None:
                raw.append((start * self.frame, i * self.frame))
                start = None
        if start is not None:
            raw.append((start * self.frame, n * self.frame))
        return _finish(raw, len(audio))


def _finish(raw: list[Region], length: int) -> list[Region]:
    """Merge short gaps, pad, and split regions longer than MAX_REGION_S."""
    gap = SAMPLE_RATE * MIN_SILENCE_MS // 1000
    pad = SAMPLE_RATE * SPEECH_PAD_MS // 1000
    longest = SAMPLE_RATE * MAX_REGION_S
    merged: list[list[int]] = []
    for a, b in raw:
        if merged and a - merged[-1][1] < gap:
            merged[-1][1] = b
        else:
            merged.append([a, b])
    out: list[Region] = []
    for a, b in merged:
        a, b = max(0, a - pad), min(length, b + pad)
        while b - a > longest:
            out.append((a, a + longest))
            a += longest
        out.append((a, b))
    return out


def make_vad(preferred: str = "silero") -> Vad:
    if preferred == "silero":
        try:
            return SileroVad()
        except ImportError:
            log.warning("Silero VAD unavailable (install the local extra); using the energy detector")
    return EnergyVad()
