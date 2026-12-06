"""Faster-Whisper on this computer (local extra). Also the offline fallback."""

from __future__ import annotations

import logging
import threading

import numpy as np

from .base import EngineResult, EngineSegment, EngineUnavailable, Word

log = logging.getLogger("tracemate.speech.local")

# FR-027 local order: the best model already downloaded is used; only the last one may be
# downloaded during a job, so a job never stalls on a multi-gigabyte download.
DEFAULT_CANDIDATES = ("large-v3-turbo", "large-v3", "medium", "small")


class FasterWhisper:
    provider = "local"

    def __init__(
        self,
        candidates: tuple[str, ...] | list[str] = DEFAULT_CANDIDATES,
        device: str = "cpu",
        compute_type: str = "int8",
        models_dir: str | None = None,
        allow_download: bool = True,
    ) -> None:
        self.candidates = tuple(candidates)
        self.device = device
        self.compute_type = compute_type
        self.models_dir = models_dir
        self.allow_download = allow_download
        self.model_name = self.candidates[-1]
        self._model = None
        self._lock = threading.Lock()

    @property
    def name(self) -> str:
        return f"local:{self.model_name}"

    def _load(self):
        with self._lock:
            if self._model is not None:
                return self._model
            try:
                from faster_whisper import WhisperModel
            except ImportError as e:
                raise EngineUnavailable(
                    'faster-whisper is not installed (pip install -e ".[local]")', retry_after=24 * 3600
                ) from e
            for i, candidate in enumerate(self.candidates):
                last = i == len(self.candidates) - 1
                try:
                    self._model = WhisperModel(
                        candidate,
                        device=self.device,
                        compute_type=self.compute_type,
                        download_root=self.models_dir,
                        local_files_only=not (last and self.allow_download),
                    )
                    self.model_name = candidate
                    log.info("Local speech model: %s", candidate)
                    return self._model
                except Exception as e:
                    if last:
                        raise EngineUnavailable(f"no local model available ({type(e).__name__})", 3600) from e
                    log.info("Local model %s not downloaded; trying the next one", candidate)
        return self._model

    def language_probabilities(self, audio: np.ndarray) -> list[tuple[str, float]]:
        _, _, probabilities = self._load().detect_language(audio)
        return list(probabilities)

    def transcribe(
        self, audio: np.ndarray, *, language: str | None, prompt: str | None, temperature: float = 0.0
    ) -> EngineResult:
        segments, info = self._load().transcribe(
            audio,
            language=language,
            task="transcribe",
            beam_size=5,
            temperature=temperature,
            vad_filter=False,  # the stage already removed silence
            word_timestamps=True,
            condition_on_previous_text=False,
            initial_prompt=prompt,
        )
        out = tuple(
            EngineSegment(
                start_s=s.start,
                end_s=s.end,
                text=s.text.strip(),
                avg_logprob=s.avg_logprob,
                no_speech_prob=s.no_speech_prob,
                compression_ratio=s.compression_ratio,
                words=tuple(Word(w.word.strip(), w.start, w.end) for w in (s.words or ())),
            )
            for s in segments
        )
        return EngineResult(segments=out, language=getattr(info, "language", language), model=self.name)
