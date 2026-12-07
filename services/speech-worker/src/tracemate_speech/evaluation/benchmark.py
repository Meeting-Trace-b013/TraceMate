"""Run one speech engine configuration over every recording of a labelled set (Task 2.17).

Each configuration is a single engine with no fallback, so a score always belongs to one
model. Every configuration uses the same speech stage (same VAD, windows and guards).

    <runs>/<label>/<recording id>.txt    transcript (input for tm-speech-eval score)
    <runs>/<label>/<recording id>.json   segments with times, language, confidence
    <runs>/<label>/run.json              numbers only: engine, settings, timing, failures

Finished recordings are skipped on the next run, so a rate limit or a closed laptop only
costs the recordings that are left.
"""

from __future__ import annotations

import json
import re
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

from .. import __version__
from ..audio import SAMPLE_RATE, load_audio_file
from ..engines.base import LanguageDetector, Transcriber
from ..stage import AllEnginesUnavailable, SpeechSettings, SpeechStage, TranscriptSegment
from ..vad import Vad
from .dataset import Dataset


def default_label(engine: str, language: str, vocabulary: str = "") -> str:
    """'groq:whisper-large-v3' + 'ar' -> 'groq-whisper-large-v3@ar' (+vocab when a vocabulary is used)."""
    base = re.sub(r"[^A-Za-z0-9._-]+", "-", engine).strip("-")
    return f"{base}@{language}" + ("+vocab" if vocabulary.strip() else "")


@dataclass
class RecordingRun:
    id: str
    status: str  # done | skipped | failed
    audio_s: float = 0.0
    processing_s: float = 0.0
    speech_s: float = 0.0
    windows: int = 0
    lines: int = 0
    error: str = ""


@dataclass
class BenchmarkRun:
    label: str
    out_dir: Path
    recordings: list[RecordingRun] = field(default_factory=list)

    @property
    def failed(self) -> list[str]:
        return [r.id for r in self.recordings if r.status == "failed"]


def _load_run_file(path: Path) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


def run_configuration(
    dataset: Dataset,
    engine: Transcriber,
    vad: Vad,
    settings: SpeechSettings,
    runs_dir: str | Path,
    label: str | None = None,
    detector: LanguageDetector | None = None,
    max_wait_s: float = 300.0,
    redo: bool = False,
    sleep: Callable[[float], None] = time.sleep,
    clock: Callable[[], float] = time.perf_counter,
    progress: Callable[[str], None] = print,
    load_audio: Callable[[Path], object] = load_audio_file,
) -> BenchmarkRun:
    label = label or default_label(engine.name, settings.language_mode, settings.vocabulary)
    out = Path(runs_dir) / label
    out.mkdir(parents=True, exist_ok=True)
    previous = {r["id"]: r for r in _load_run_file(out / "run.json").get("recordings", [])}
    run = BenchmarkRun(label=label, out_dir=out)
    stage = SpeechStage([engine], vad, detector)

    for rec in dataset.recordings:
        txt = out / f"{rec.id}.txt"
        if txt.exists() and not redo and previous.get(rec.id, {}).get("status") in ("done", "skipped"):
            kept = dict(previous[rec.id])
            kept["status"] = "skipped"
            run.recordings.append(RecordingRun(**{k: kept[k] for k in RecordingRun.__dataclass_fields__ if k in kept}))
            progress(f"{rec.id}: already done")
            continue
        if rec.audio is None or not rec.audio.is_file():
            run.recordings.append(RecordingRun(rec.id, "failed", error="audio file not found"))
            progress(f"{rec.id}: audio file not found")
            continue
        try:
            audio = load_audio(rec.audio)
        except Exception as e:
            run.recordings.append(RecordingRun(rec.id, "failed", error=f"cannot decode ({type(e).__name__})"))
            progress(f"{rec.id}: cannot decode audio")
            continue
        completed: dict[int, list[TranscriptSegment]] = {}
        started = clock()
        waited = 0.0
        while True:
            try:
                result = stage.run(audio, settings, completed, on_window=completed.__setitem__)
                break
            except AllEnginesUnavailable as e:
                if e.retry_after > max_wait_s:
                    result = None
                    error = f"engine unavailable, retry in {e.retry_after:.0f} s ({'; '.join(e.reasons)[:120]})"
                    break
                progress(f"{rec.id}: {engine.name} unavailable, waiting {e.retry_after:.0f} s")
                sleep(e.retry_after)
                waited += e.retry_after
                stage.cooldown.clear()
        processing = clock() - started - waited
        audio_s = len(audio) / SAMPLE_RATE
        if result is None:
            run.recordings.append(RecordingRun(rec.id, "failed", audio_s=audio_s, error=error))
            progress(f"{rec.id}: stopped, {error}")
            # The engine is out of quota: the remaining recordings would fail the same way.
            for rest in dataset.recordings[len(run.recordings) :]:
                if rest.id not in {r.id for r in run.recordings}:
                    run.recordings.append(RecordingRun(rest.id, "failed", error="not attempted (engine unavailable)"))
            break
        txt.write_text("\n".join(s.text for s in result.segments) + "\n", encoding="utf-8")
        (out / f"{rec.id}.json").write_text(
            json.dumps({"recording": rec.id, "segments": [s.to_dict() for s in result.segments]}, ensure_ascii=False),
            encoding="utf-8",
        )
        run.recordings.append(
            RecordingRun(
                rec.id,
                "done",
                audio_s=round(audio_s, 2),
                processing_s=round(processing, 2),
                speech_s=round(result.speech_s, 2),
                windows=result.windows,
                lines=len(result.segments),
            )
        )
        progress(f"{rec.id}: {audio_s:.0f} s audio in {processing:.0f} s, {len(result.segments)} lines")

    write_run_file(run, dataset, engine, vad, settings)
    return run


def write_run_file(run: BenchmarkRun, dataset: Dataset, engine: Transcriber, vad: Vad, settings: SpeechSettings):
    data = {
        "tool": f"tracemate-speech {__version__}",
        "updated_utc": datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "dataset": dataset.name,
        "label": run.label,
        "engine": engine.name,
        "language_mode": settings.language_mode,
        "vocabulary_terms": len([t for t in settings.vocabulary.split(",") if t.strip()]),
        "context_used": bool(settings.context.strip()),
        "vad": vad.name,
        "max_window_s": settings.max_window_s,
        "recordings": [r.__dict__ for r in run.recordings],
    }
    (run.out_dir / "run.json").write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
