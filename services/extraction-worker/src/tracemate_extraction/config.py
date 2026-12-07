"""Worker configuration from environment variables (and an optional .env file).

Variable             Default
GROQ_API_KEY         (none: Groq models are skipped)
GEMINI_API_KEY       (none: Gemini models are skipped)
TM_LLM_CHAIN         the SYSTEM_ARCHITECTURE order below
TM_LLM_OLLAMA        0        (1 adds the local Ollama model at the end of the default chain)
OLLAMA_BASE_URL      http://localhost:11434/v1
TM_LLM_CHUNK_CHARS   12000

Chain specs: "groq:<model>", "gemini:<model>", "ollama:<model>", comma-separated, best first.
Keys never appear in logs or errors.
"""

from __future__ import annotations

import logging
import os
from collections.abc import Mapping
from pathlib import Path

from .llm import BASE_URLS, ModelChain, OpenAICompatibleChat

log = logging.getLogger("tracemate.extraction.config")

DEFAULT_CHAIN = (
    "groq:openai/gpt-oss-120b,groq:qwen/qwen3.8-27b,groq:openai/gpt-oss-20b,groq:llama-3.3-70b-versatile,"
    "groq:qwen/qwen3-32b,gemini:gemini-2.5-flash,gemini:gemini-flash-latest,gemini:gemini-flash-lite-latest"
)
OLLAMA_MODEL = "ollama:qwen2.5:7b"
DEFAULT_ENV_FILE = Path(__file__).resolve().parents[2] / ".env"  # services/extraction-worker/.env
KEYS = {"groq": "GROQ_API_KEY", "gemini": "GEMINI_API_KEY"}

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


def chain_spec(env: Mapping[str, str]) -> str:
    spec = env.get("TM_LLM_CHAIN") or DEFAULT_CHAIN
    if not env.get("TM_LLM_CHAIN") and env.get("TM_LLM_OLLAMA", "0").strip().lower() in ("1", "true", "yes"):
        spec += "," + OLLAMA_MODEL
    return spec


def build_chain(spec: str | None = None, env: Mapping[str, str] | None = None, **client_options) -> ModelChain:
    env = os.environ if env is None else env
    spec = spec or chain_spec(env)
    models = []
    skipped: set[str] = set()
    for entry in (s.strip() for s in spec.split(",")):
        if not entry:
            continue
        provider, _, model = entry.partition(":")
        if provider not in BASE_URLS or not model:
            raise ValueError(f"unknown model spec '{entry}' (use groq:<model>, gemini:<model> or ollama:<model>)")
        key = env.get(KEYS[provider], "") if provider in KEYS else ""
        if provider in KEYS and not key:
            skipped.add(provider)
            continue
        base_url = env.get("OLLAMA_BASE_URL") if provider == "ollama" else None
        models.append(OpenAICompatibleChat(provider, model, key, base_url, **client_options))
    for provider in sorted(skipped):
        where = ""
        if env_file_checked:
            file, exists = env_file_checked
            where = f" (looked in {file}{'' if exists else ', which does not exist'})"
        log.warning("%s is not set%s; %s models are skipped", KEYS[provider], where, provider)
    if not models:
        raise ValueError("no extraction model is configured: set GROQ_API_KEY or GEMINI_API_KEY in .env")
    return ModelChain(models)
