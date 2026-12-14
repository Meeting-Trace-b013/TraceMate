"""Worker configuration from environment variables (and an optional .env file).

Variable                 Default
GROQ_API_KEY             (none: Groq engines are skipped)
GROQ_BASE_URL            https://api.groq.com/openai/v1
COHERE_API_KEY           (none: Cohere engines are skipped)
COHERE_BASE_URL          https://api.cohere.com/v2
GEMINI_API_KEY           (none: Gemini engines are skipped)
GEMINI_BASE_URL          https://generativelanguage.googleapis.com/v1beta
TM_SPEECH_ENGINES        gemini:gemini-3.8-flash,gemini:gemini-3.6-flash,cohere:cohere-transcribe-2.0,
                         groq:whisper-large-v3,local   (ADR 033)
TM_LOCAL_MODELS          large-v3-turbo,large-v3,medium,small   (for the "local" engine)
TM_DETECTOR_MODEL        small    (local model for per-region language detection)
TM_WHISPER_DEVICE        cpu      (cuda with an NVIDIA GPU)
TM_WHISPER_COMPUTE_TYPE  int8     (float16 on GPU)
TM_MODELS_DIR            (Faster-Whisper's default cache)
TM_VAD                   silero   (energy = dependency-free fallback)

Engine specs: "groq:<model>", "cohere:<model>" (default cohere-transcribe-arabic-07-2026),
"gemini:<model>" (default gemini-3.8-flash), "local" (best downloaded of TM_LOCAL_MODELS), "local:<model>",
"placeholder". Keys never appear in logs or errors.
"""

from __future__ import annotations

import logging
import os
from collections.abc import Mapping
from pathlib import Path

from .engines import cohere, gemini
from .engines.base import LanguageDetector, Transcriber
from .engines.groq import DEFAULT_BASE_URL, GroqWhisper
from .engines.local import DEFAULT_CANDIDATES, FasterWhisper
from .engines.scripted import PlaceholderTranscriber

log = logging.getLogger("tracemate.speech.config")

# Order of ADR 033: Gemini 3.8 Flash, Gemini 3.6 Flash (Google counts rate limits per model, so it can
# take over when 3.8 is out of quota), Cohere Transcribe 2.0, Groq whisper-large-v3, then local Whisper.
# An engine whose key is missing is skipped with a warning, so the chain still works with only a Groq key.
DEFAULT_ENGINES = (
    "gemini:gemini-3.8-flash,gemini:gemini-3.6-flash,cohere:cohere-transcribe-2.0,groq:whisper-large-v3,local"
)
DEFAULT_ENV_FILE = Path(__file__).resolve().parents[2] / ".env"  # services/speech-worker/.env

# Where the last load_env_file call looked, so a missing key can name the file.
env_file_checked: tuple[Path, bool] | None = None


def load_env_file(path: str | Path, environ: dict | None = None) -> bool:
    """Read KEY=VALUE lines into the environment without overriding variables already set.
    A variable that exists but is empty does not hide the file's value."""
    global env_file_checked
    env = os.environ if environ is None else environ
    file = Path(path)
    env_file_checked = (file, file.is_file())
    if not file.is_file():
        return False
    for raw in file.read_text(encoding="utf-8-sig").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key, value = key.strip().removeprefix("export ").strip(), value.strip().strip('"').strip("'")
        if key and not env.get(key):
            env[key] = value
    return True


def _local(env: Mapping[str, str], candidates: tuple[str, ...]) -> FasterWhisper:
    return FasterWhisper(
        candidates,
        device=env.get("TM_WHISPER_DEVICE", "cpu"),
        compute_type=env.get("TM_WHISPER_COMPUTE_TYPE", "int8"),
        models_dir=env.get("TM_MODELS_DIR") or None,
    )


def build_engines(spec: str | None = None, env: Mapping[str, str] | None = None) -> list[Transcriber]:
    env = os.environ if env is None else env
    spec = spec or env.get("TM_SPEECH_ENGINES") or DEFAULT_ENGINES
    key = env.get("GROQ_API_KEY", "")
    cohere_key = env.get("COHERE_API_KEY", "")
    gemini_key = env.get("GEMINI_API_KEY", "")
    engines: list[Transcriber] = []
    skipped_groq = False
    skipped_cohere = False
    skipped_gemini = False
    for item in (s.strip() for s in spec.split(",")):
        if not item:
            continue
        kind, _, model = item.partition(":")
        if kind == "groq":
            if not key:
                skipped_groq = True
                continue
            engines.append(GroqWhisper(model or "whisper-large-v3", key, env.get("GROQ_BASE_URL") or DEFAULT_BASE_URL))
        elif kind == "cohere":
            if not cohere_key:
                skipped_cohere = True
                continue
            engines.append(
                cohere.CohereTranscribe(
                    model or cohere.DEFAULT_MODEL, cohere_key, env.get("COHERE_BASE_URL") or cohere.DEFAULT_BASE_URL
                )
            )
        elif kind == "gemini":
            if not gemini_key:
                skipped_gemini = True
                continue
            engines.append(
                gemini.GeminiTranscribe(
                    model or gemini.DEFAULT_MODEL, gemini_key, env.get("GEMINI_BASE_URL") or gemini.DEFAULT_BASE_URL
                )
            )
        elif kind == "local":
            names = env.get("TM_LOCAL_MODELS")
            candidates = (model,) if model else tuple(n.strip() for n in names.split(",")) if names else None
            engines.append(_local(env, candidates or DEFAULT_CANDIDATES))
        elif kind == "placeholder":
            engines.append(PlaceholderTranscriber())
        else:
            raise ValueError(
                f"unknown speech engine '{item}' (use groq:<model>, cohere:<model>, gemini:<model>, local, "
                "local:<model>, placeholder)"
            )
    where = ""
    if env_file_checked:
        file, found = env_file_checked
        where = f" (looked in {file}{'' if found else ', which does not exist'})"
    if skipped_groq:
        log.warning("GROQ_API_KEY is not set%s; Groq speech engines are skipped", where)
    if skipped_cohere:
        log.warning("COHERE_API_KEY is not set%s; Cohere speech engines are skipped", where)
    if skipped_gemini:
        log.warning("GEMINI_API_KEY is not set%s; Gemini speech engines are skipped", where)
    if not engines:
        raise ValueError("no usable speech engine (set GROQ_API_KEY, COHERE_API_KEY or GEMINI_API_KEY, or add 'local')")
    return engines


def build_detector(env: Mapping[str, str] | None = None) -> LanguageDetector:
    env = os.environ if env is None else env
    return _local(env, (env.get("TM_DETECTOR_MODEL", "small"),))
