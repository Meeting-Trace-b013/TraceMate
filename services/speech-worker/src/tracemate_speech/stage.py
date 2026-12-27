"""Speech stage: silence removal and transcription behind swappable engines (Task 2.19, FR-027).

    track audio --VAD--> speech regions --group--> windows (<= 5 min of speech, one language)
               --engine chain + guards--> segments --map back--> track timeline

Each window is sent to the first available engine of the chain (TM_SPEECH_ENGINES, see
config.py). An engine without timestamps gets one request per speech region instead (ADR 032).
A window's result is reported through ``on_window`` as soon as it is finished, so a retry after
a failure only does the windows that are left.
"""

from __future__ import annotations

import logging
import math
import time
from collections import Counter
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field, replace

import numpy as np

from .audio import SAMPLE_RATE, rms
from .engines.base import EngineResult, EngineSegment, EngineUnavailable, LanguageDetector, Transcriber, Word
from .guards import (
    REPETITIVE_RATIO,
    build_prompt,
    collapse_repeats,
    compression_ratio,
    is_hallucination,
    is_silence_guess,
    leaks_prompt,
)
from .language import ALLOWED, needs_detection, normalize_mode, pick_language, restrict
from .vad import Region, Vad

log = logging.getLogger("tracemate.speech.stage")

MAX_WINDOW_S = 300.0  # SYSTEM_ARCHITECTURE: at most five minutes of speech per request
WINDOW_GAP_S = 0.6  # silence placed between regions inside one window
RETRY_TEMPERATURE = 0.3
# Engines without timestamps (ADR 032): neighbouring speech regions are joined into requests of
# at most TEXT_ONLY_CHUNK_S of window audio, so the model has context and each line still gets
# the times of the regions it covers. Chunks with too little or too quiet speech are not sent,
# because text-only models invent text for them.
TEXT_ONLY_CHUNK_S = 30.0
TEXT_ONLY_MIN_SPEECH_S = 0.5
TEXT_ONLY_MIN_RMS = 0.002  # about -54 dBFS
# A line never holds speech from both sides of a longer silence than this between two speech
# regions (FR-013). Lines are ordered by their start, so a line that ran on across a silence would
# put its later words before what other participants said during it.
MAX_LINE_SILENCE_S = 1.0
# Background sound can hide a silence from the VAD, so a line is also split between two words that
# are further apart than this on the track, even inside one speech region. A lower limit keeps more
# short replies in order; timeline.join_lines undoes the split when nobody replied (ADR 032).
MAX_WORD_GAP_S = 1.0
MAX_WORD_S = 2.0  # an engine may stretch a word's end over the quiet time after it


@dataclass(frozen=True)
class SpeechSettings:
    language_mode: str = "ar"  # FR-018: ar (default), en, mixed, auto
    vocabulary: str = ""  # project names and technical terms
    context: str = ""  # project name, meeting title, participant names
    max_window_s: float = MAX_WINDOW_S
    gap_s: float = WINDOW_GAP_S
    text_only_chunk_s: float = TEXT_ONLY_CHUNK_S
    text_only_min_speech_s: float = TEXT_ONLY_MIN_SPEECH_S
    text_only_min_rms: float = TEXT_ONLY_MIN_RMS


@dataclass(frozen=True)
class TranscriptSegment:
    """One transcript line on the track timeline (seconds from the first sample of the track)."""

    start_s: float
    end_s: float
    text: str
    language: str
    confidence: float | None
    engine: str
    rms: float
    window: int
    words: tuple[Word, ...] = ()

    def to_dict(self) -> dict:
        return {
            "start_s": round(self.start_s, 3),
            "end_s": round(self.end_s, 3),
            "text": self.text,
            "language": self.language,
            "confidence": self.confidence,
            "engine": self.engine,
            "rms": round(self.rms, 5),
            "window": self.window,
            "words": [{"w": w.text, "s": round(w.start_s, 2), "e": round(w.end_s, 2)} for w in self.words],
        }


@dataclass(frozen=True)
class _Piece:
    region: Region
    start_s: float  # position inside the window audio
    end_s: float


@dataclass(frozen=True)
class Window:
    index: int
    language: str | None  # None: the engine detects it
    pieces: tuple[_Piece, ...]

    @property
    def regions(self) -> tuple[Region, ...]:
        return tuple(p.region for p in self.pieces)

    @property
    def duration_s(self) -> float:
        return self.pieces[-1].end_s if self.pieces else 0.0

    def build_audio(self, audio: np.ndarray, gap_s: float) -> np.ndarray:
        gap = np.zeros(int(round(gap_s * SAMPLE_RATE)), dtype=np.float32)
        parts: list[np.ndarray] = []
        for i, piece in enumerate(self.pieces):
            if i:
                parts.append(gap)
            a, b = piece.region
            parts.append(audio[a:b])
        return np.concatenate(parts) if parts else np.zeros(0, dtype=np.float32)

    def to_track_time(self, t: float) -> float:
        """Map a time inside the window audio back to the unaltered track timeline.
        Times that fall in an inserted gap snap to the nearest region edge."""

        def distance(p: _Piece) -> float:
            return 0.0 if p.start_s <= t <= p.end_s else min(abs(t - p.start_s), abs(t - p.end_s))

        piece = min(self.pieces, key=distance)
        t = min(max(t, piece.start_s), piece.end_s)
        return piece.region[0] / SAMPLE_RATE + (t - piece.start_s)

    def piece_at(self, t: float) -> int:
        """Index of the piece that holds a time inside the window audio, or the nearest one."""
        return min(
            range(len(self.pieces)),
            key=lambda i: max(self.pieces[i].start_s - t, t - self.pieces[i].end_s, 0.0),
        )


def plan_windows(
    regions: Sequence[Region], languages: Sequence[str | None], max_window_s: float, gap_s: float
) -> list[Window]:
    """Group consecutive regions with the same language into windows of at most max_window_s."""
    windows: list[Window] = []
    pieces: list[_Piece] = []
    current: str | None = None
    cursor = 0.0

    def close() -> None:
        if pieces:
            windows.append(Window(len(windows), current, tuple(pieces)))

    for (a, b), language in zip(regions, languages, strict=True):
        duration = (b - a) / SAMPLE_RATE
        fits = pieces and language == current and cursor + gap_s + duration <= max_window_s
        if not fits:
            close()
            pieces, current, cursor = [], language, 0.0
        else:
            cursor += gap_s
        pieces.append(_Piece((a, b), cursor, cursor + duration))
        cursor += duration
    close()
    return windows


def _silence_s(before: _Piece, after: _Piece) -> float:
    """Track time between two pieces. The window audio holds only gap_s of it."""
    return (after.region[0] - before.region[1]) / SAMPLE_RATE


def plan_chunks(pieces: Sequence[_Piece], max_s: float, max_silence_s: float = math.inf) -> list[tuple[_Piece, ...]]:
    """Join consecutive pieces of a window while the chunk spans at most max_s of window audio and
    no silence between two of them is longer than max_silence_s of track time.
    A single piece longer than max_s (not produced by the VAD) is its own chunk."""
    chunks: list[tuple[_Piece, ...]] = []
    current: list[_Piece] = []
    for piece in pieces:
        if current and (piece.end_s - current[0].start_s > max_s or _silence_s(current[-1], piece) > max_silence_s):
            chunks.append(tuple(current))
            current = []
        current.append(piece)
    if current:
        chunks.append(tuple(current))
    return chunks


def _cut_text(text: str, words: Sequence[Word], counts: Sequence[int]) -> list[str]:
    """Cut text into len(counts) parts, where part i holds the next counts[i] words. Engines may
    write a word differently in the text and in the word list (punctuation, "10 %"), so the cuts are
    placed by the share of letters and digits before them. Every token of the text is kept."""

    def size(value: str) -> int:
        return sum(ch.isalnum() for ch in value)

    spoken = max(sum(size(w.text) for w in words), 1)
    tokens = text.split()
    before = [0]
    for token in tokens:
        before.append(before[-1] + size(token))
    parts, start, done = [], 0, 0
    for count in counts[:-1]:
        done += count
        target = sum(size(w.text) for w in words[:done]) / spoken * before[-1]
        # Between equally good cuts take the last, so a lone punctuation mark stays with its sentence.
        cut = min(range(start, len(tokens) + 1), key=lambda i: (abs(before[i] - target), -i))
        parts.append(" ".join(tokens[start:cut]))
        start = cut
    return [*parts, " ".join(tokens[start:])]


def _word_end_s(word: Word) -> float:
    return min(word.end_s, word.start_s + MAX_WORD_S)


def _join_first_words(words: Sequence[Word], window: Window) -> list[Word]:
    """Move a sentence's first word back to its sentence when the engine timed it before a long silence.
    Two words on both sides of a silence begin at least the window's gap apart. A lone word closer than
    that to the next word was spoken with it, so it gets the start of the next word's region."""
    out = list(words)
    for i in range(len(out) - 1):
        word, following = out[i], out[i + 1]
        before = window.pieces[window.piece_at((word.start_s + word.end_s) / 2)]
        after = window.pieces[window.piece_at((following.start_s + following.end_s) / 2)]
        if _silence_s(before, after) <= MAX_LINE_SILENCE_S:
            continue
        gap = after.start_s - before.end_s
        alone = i == 0 or word.start_s - _word_end_s(out[i - 1]) >= gap
        if alone and following.start_s - word.start_s < gap:
            start = after.start_s
            out[i] = Word(word.text, start, max(start, min(word.end_s, following.start_s)))
    return out


def split_at_silences(segment: EngineSegment, window: Window) -> list[EngineSegment]:
    """Split an engine's segment wherever its words lie on both sides of a silence longer than
    MAX_LINE_SILENCE_S, which the window audio shortened to gap_s. Each part keeps its own words'
    times, held inside the regions those words were spoken in. A segment without word times is
    returned as it is: nothing says where its text would be cut."""
    groups: list[tuple[int, int, list[Word]]] = []  # first piece, last piece, words
    for word in _join_first_words(segment.words, window):
        # The middle of a word is in its own region even when the engine stretches it into the gap.
        at = window.piece_at((word.start_s + word.end_s) / 2)
        if groups:
            first, last, spoken = groups[-1]
            at = max(at, last)
            silence = 0.0 if at == last else _silence_s(window.pieces[last], window.pieces[at])
            word_gap = window.to_track_time(word.start_s) - window.to_track_time(_word_end_s(spoken[-1]))
            if silence <= MAX_LINE_SILENCE_S and word_gap <= MAX_WORD_GAP_S:
                groups[-1] = (first, at, [*spoken, word])
                continue
        groups.append((at, at, [word]))
    if not groups:
        return [segment]
    texts = _cut_text(segment.text, segment.words, [len(words) for _, _, words in groups])
    parts = []
    for i, ((first, last, words), text) in enumerate(zip(groups, texts, strict=True)):
        start = segment.start_s if i == 0 else words[0].start_s
        end = segment.end_s if i == len(groups) - 1 else _word_end_s(words[-1])
        low, high = window.pieces[first].start_s, window.pieces[last].end_s
        start = min(max(start, low), high)
        parts.append(replace(segment, start_s=start, end_s=max(min(end, high), start), text=text, words=tuple(words)))
    return parts


class AllEnginesUnavailable(Exception):
    """No engine could transcribe a window. Finished windows were already reported."""

    def __init__(self, window: int, retry_after: float, reasons: list[str]) -> None:
        super().__init__(f"no speech engine available for window {window}: {'; '.join(reasons) or 'all cooling down'}")
        self.window = window
        self.retry_after = retry_after
        self.reasons = reasons


@dataclass
class StageResult:
    segments: list[TranscriptSegment]
    regions: int
    windows: int
    speech_s: float
    vad: str
    engines_used: Counter = field(default_factory=Counter)


class SpeechStage:
    def __init__(
        self,
        engines: Sequence[Transcriber],
        vad: Vad,
        detector: LanguageDetector | None = None,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        if not engines:
            raise ValueError("at least one speech engine is required")
        self.engines = list(engines)
        self.vad = vad
        self.detector = detector
        self._clock = clock
        self.cooldown: dict[str, float] = {}

    # ---- public ----
    def run(
        self,
        audio: np.ndarray,
        settings: SpeechSettings = SpeechSettings(),
        completed: dict[int, list[TranscriptSegment]] | None = None,
        on_window: Callable[[int, list[TranscriptSegment]], None] | None = None,
    ) -> StageResult:
        """Transcribe one track. ``completed`` holds windows finished by an earlier attempt
        (checkpoint resume); they are reused, not sent again."""
        mode = normalize_mode(settings.language_mode)
        regions = self.vad.regions(audio)
        languages = [self._region_language(audio[a:b], mode) for a, b in regions]
        windows = plan_windows(regions, languages, settings.max_window_s, settings.gap_s)
        completed = completed or {}
        segments: list[TranscriptSegment] = []
        used: Counter = Counter()
        for window in windows:
            if window.index in completed:
                found = completed[window.index]
            else:
                found = self._transcribe_window(audio, window, settings)
                if on_window:
                    on_window(window.index, found)
            for s in found:
                used[s.engine] += 1
            segments.extend(found)
        segments.sort(key=lambda s: (s.start_s, s.end_s))
        return StageResult(
            segments=segments,
            regions=len(regions),
            windows=len(windows),
            speech_s=sum(b - a for a, b in regions) / SAMPLE_RATE,
            vad=self.vad.name,
            engines_used=used,
        )

    # ---- language ----
    def _region_language(self, clip: np.ndarray, mode: str) -> str | None:
        if not needs_detection(mode):
            return mode
        if self.detector is None:
            return None
        try:
            return pick_language(mode, self.detector.language_probabilities(clip))
        except Exception as e:  # detector model missing or failing: the engine detects instead
            log.warning("Language detection unavailable (%s); the speech engine will detect", type(e).__name__)
            self.detector = None
            return None

    # ---- engines ----
    def _transcribe_window(self, audio: np.ndarray, window: Window, settings: SpeechSettings):
        clip = window.build_audio(audio, settings.gap_s)
        reasons: list[str] = []
        for engine in self.engines:
            now = self._clock()
            if now < self.cooldown.get(engine.name, 0.0):
                continue
            try:
                if getattr(engine, "timestamps", True):
                    language, result = self._guarded(engine, clip, window.language, settings)
                else:
                    language, result = self._text_only(engine, clip, window, settings)
            except EngineUnavailable as e:
                log.warning("%s unavailable: %s", engine.name, e)
                reasons.append(f"{engine.name}: {e}")
                until = now + e.retry_after
                targets = [x for x in self.engines if x.provider == engine.provider] if e.provider_wide else [engine]
                for target in targets:
                    self.cooldown[target.name] = max(self.cooldown.get(target.name, 0.0), until)
                continue
            return self._to_track(audio, window, language, result, engine.name)
        waits = [t - self._clock() for t in self.cooldown.values()]
        raise AllEnginesUnavailable(window.index, max(1.0, min(waits, default=60.0)), reasons)

    def _text_only(
        self, engine: Transcriber, clip: np.ndarray, window: Window, settings: SpeechSettings
    ) -> tuple[str, EngineResult]:
        """Engines without timestamps (e.g. Cohere's Arabic model) get one request per chunk of
        neighbouring speech regions (plan_chunks). A chunk may join speech across a long silence only
        when the engine answers with word times, because the line is then split there again
        (split_at_silences). Without word times each side of the silence is its own request, and a
        line has the start of its first region and the end of its last (FR-013)."""
        language: str | None = window.language
        segments: list[EngineSegment] = []
        model = ""
        has_words = getattr(engine, "words", False)
        max_silence_s = math.inf if has_words else MAX_LINE_SILENCE_S
        chunks = plan_chunks(window.pieces, settings.text_only_chunk_s, max_silence_s)
        while chunks:
            chunk = chunks.pop(0)
            start, end = chunk[0].start_s, chunk[-1].end_s
            audio = clip[int(round(start * SAMPLE_RATE)) : int(round(end * SAMPLE_RATE))]
            speech_s = sum(p.end_s - p.start_s for p in chunk)
            if speech_s < settings.text_only_min_speech_s or rms(audio) < settings.text_only_min_rms:
                continue
            language, result = self._guarded(engine, audio, window.language, settings)
            model = result.model or model
            text = " ".join(s.text.strip() for s in result.segments if s.text.strip())
            if not text:
                continue
            words = tuple(
                Word(w.text, start + w.start_s, start + w.end_s) for s in result.segments for w in s.words if has_words
            )
            if words:
                start, end = words[0].start_s, max(words[-1].end_s, words[0].start_s)
            else:
                # The answer came without the promised word times: ask again for each side of a silence.
                sides = plan_chunks(chunk, math.inf, MAX_LINE_SILENCE_S)
                if len(sides) > 1:
                    chunks = sides + chunks
                    continue
            segments.append(EngineSegment(start, end, text, words=words))
        return language or "ar", EngineResult(segments=tuple(segments), language=language, model=model)

    def _guarded(
        self, engine: Transcriber, clip: np.ndarray, language: str | None, settings: SpeechSettings
    ) -> tuple[str, EngineResult]:
        takes_prompt = getattr(engine, "prompts", True)
        prompt = build_prompt(language, settings.vocabulary, settings.context) if takes_prompt else None
        result = engine.transcribe(clip, language=language, prompt=prompt)
        if language is None:
            language = restrict(result.language)
            detected = (result.language or "").lower()
            if detected not in ALLOWED and detected not in ("arabic", "english"):
                # The engine guessed a language outside the project (e.g. Romanian): force an allowed one.
                prompt = build_prompt(language, settings.vocabulary, settings.context) if takes_prompt else None
                result = engine.transcribe(clip, language=language, prompt=prompt)
        if prompt and any(leaks_prompt(s.text, prompt) for s in result.segments):
            # Never put prompt words in someone's mouth: redo this window without the prompt.
            prompt = None
            result = engine.transcribe(clip, language=language, prompt=None)
        worst = _worst_ratio(result.segments)
        if worst > REPETITIVE_RATIO:
            retry = engine.transcribe(clip, language=language, prompt=prompt, temperature=RETRY_TEMPERATURE)
            if _worst_ratio(retry.segments) < worst:
                result = retry
        return language, result

    def _to_track(
        self, audio: np.ndarray, window: Window, language: str, result: EngineResult, engine_name: str
    ) -> list[TranscriptSegment]:
        out: list[TranscriptSegment] = []
        for s in (part for segment in result.segments for part in split_at_silences(segment, window)):
            if is_hallucination(s.text) or is_silence_guess(s.no_speech_prob, s.avg_logprob):
                continue
            text = collapse_repeats(s.text)
            if not text:
                continue
            start, end = window.to_track_time(s.start_s), window.to_track_time(s.end_s)
            if end <= start:
                end = start + max(0.2, s.end_s - s.start_s)
            words = tuple(
                Word(w.text, round(window.to_track_time(w.start_s), 3), round(window.to_track_time(w.end_s), 3))
                for w in s.words
            )
            out.append(
                TranscriptSegment(
                    start_s=start,
                    end_s=end,
                    text=text,
                    language=language,
                    confidence=round(math.exp(s.avg_logprob), 3) if s.avg_logprob is not None else None,
                    engine=result.model or engine_name,
                    rms=rms(audio[int(start * SAMPLE_RATE) : int(end * SAMPLE_RATE)]),
                    window=window.index,
                    words=words,
                )
            )
        return out


def _worst_ratio(segments: Sequence[EngineSegment]) -> float:
    return max(
        (s.compression_ratio if s.compression_ratio is not None else compression_ratio(s.text) for s in segments),
        default=0.0,
    )
