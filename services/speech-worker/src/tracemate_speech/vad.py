"""Voice activity detection: find the parts of a track that contain speech.

SileroVad (via faster-whisper, local extra) is the specified detector and the default. EnergyVad
needs no extra package and is used only when it is chosen: a missing Silero stops the worker at
start, because a silent change of detector puts transcript lines in the wrong order (ADR 013).
Regions are (start_sample, end_sample) at 16 kHz on the unaltered track timeline.
"""

from __future__ import annotations

from typing import Protocol

import numpy as np

from .audio import SAMPLE_RATE

Region = tuple[int, int]

# Values carried over from the TraceMate prototype.
MIN_SILENCE_MS = 600
SPEECH_PAD_MS = 250
MAX_REGION_S = 25
# Lower than Silero's own 0.5, so quiet words are kept. Compared with 0.2, 0.5 and 0.65 on Arabic,
# English and mixed synthetic speech in noise (ADR 013).
SILERO_THRESHOLD = 0.35

# EnergyVad measures the background around each moment, because it can change during a meeting.
NOISE_WINDOW_S = 30
MUTED = 1e-5  # quieter than any microphone: muted or missing audio
MAX_NOISE = 10 ** (-35 / 20)  # louder than this is speech without pauses, not background


class Vad(Protocol):
    name: str

    def regions(self, audio: np.ndarray) -> list[Region]: ...


class VadUnavailable(ValueError):
    """The chosen detector cannot run here."""


class SileroVad:
    name = "silero"

    def __init__(self) -> None:
        try:
            from faster_whisper.vad import VadOptions, get_speech_timestamps, get_vad_model

            get_vad_model()  # part of the package, not a download: a broken install stops here, not in a job
        except Exception as e:
            raise VadUnavailable(
                f"the Silero speech detector is not available ({type(e).__name__}). Install it with "
                'pip install -e ".[local]" in services/speech-worker, or choose the less accurate '
                "energy detector with --vad energy or TM_VAD=energy"
            ) from e
        self._get = get_speech_timestamps
        self._options = VadOptions(
            threshold=SILERO_THRESHOLD,
            min_silence_duration_ms=MIN_SILENCE_MS,
            speech_pad_ms=SPEECH_PAD_MS,
            max_speech_duration_s=MAX_REGION_S,
        )

    def regions(self, audio: np.ndarray) -> list[Region]:
        if not len(audio):
            return []
        return [(int(r["start"]), int(r["end"])) for r in self._get(audio, self._options)]


class EnergyVad:
    """Frame energy above the background sound around it. Less accurate than Silero on noise and music."""

    name = "energy"

    def __init__(self, frame_ms: int = 30, threshold_db: float = 8.0, floor: float = 1e-3) -> None:
        self.frame = SAMPLE_RATE * frame_ms // 1000
        self.per_second = 1000 // frame_ms
        self.threshold_db = threshold_db
        self.floor = floor

    def regions(self, audio: np.ndarray) -> list[Region]:
        n = len(audio) // self.frame
        if n == 0:
            return []
        frames = audio[: n * self.frame].reshape(n, self.frame).astype(np.float64)
        energy = np.sqrt(np.mean(frames**2, axis=1))
        threshold = np.maximum(self._background(energy) * 10 ** (self.threshold_db / 20), self.floor)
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

    def _background(self, energy: np.ndarray) -> np.ndarray:
        """The background level around each frame: the quiet frames of the NOISE_WINDOW_S around it.
        Muted audio is exactly silent and says nothing about the background, so it is left out."""
        background = np.zeros(len(energy))
        half = NOISE_WINDOW_S * self.per_second // 2
        for i in range(0, len(energy), self.per_second):
            around = energy[max(0, i - half) : i + half]
            around = around[around > MUTED]
            if len(around):
                background[i : i + self.per_second] = np.percentile(around, 10)
        return np.minimum(background, MAX_NOISE)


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


def make_vad(name: str = "silero") -> Vad:
    """The detector with this name. Raises VadUnavailable, never swaps one for the other."""
    if name == "silero":
        return SileroVad()
    if name == "energy":
        return EnergyVad()
    raise VadUnavailable(f"unknown speech detector '{name}' (use silero or energy)")
