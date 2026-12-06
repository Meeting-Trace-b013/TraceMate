"""tm-speech: run the speech stage on local recordings.

  tm-speech transcribe <audio files...> --out <folder> [--language ar|en|mixed|auto]
                       [--engines groq:whisper-large-v3,local] [--vocabulary "TraceMate, backend"]

For each file it writes <name>.txt (plain text, input for tm-speech-eval score) and
<name>.json (segments with track times, language, confidence and engine). Transcript text is
written only to the output folder, never printed or logged. Keep that folder outside Git.
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import sys
from pathlib import Path

from . import __version__
from .audio import load_audio_file
from .config import build_detector, build_engines, load_env_file
from .language import MODES, needs_detection, normalize_mode
from .stage import AllEnginesUnavailable, SpeechSettings, SpeechStage
from .vad import make_vad

DEFAULT_ENV_FILE = Path(__file__).resolve().parents[2] / ".env"  # services/speech-worker/.env


def _transcribe(args: argparse.Namespace) -> int:
    mode = normalize_mode(args.language)
    engines = build_engines(args.engines)
    detector = build_detector() if needs_detection(mode) and not args.no_detector else None
    stage = SpeechStage(engines, make_vad(args.vad or os.environ.get("TM_VAD", "silero")), detector)
    settings = SpeechSettings(language_mode=mode, vocabulary=args.vocabulary or "", context=args.context or "")
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    print(f"Engines: {', '.join(e.name for e in engines)} | VAD: {stage.vad.name} | language: {mode}")
    failed = 0
    for file in args.files:
        path = Path(file)
        try:
            audio = load_audio_file(path)
            result = stage.run(audio, settings)
        except AllEnginesUnavailable as e:
            print(f"{path.name}: stopped, {e} (retry in about {e.retry_after:.0f} s)")
            failed += 1
            continue
        except Exception as e:
            print(f"{path.name}: failed ({type(e).__name__}: {e})")
            failed += 1
            continue
        stem = args.name if args.name and len(args.files) == 1 else path.stem
        (out / f"{stem}.txt").write_text("\n".join(s.text for s in result.segments) + "\n", encoding="utf-8")
        (out / f"{stem}.json").write_text(
            json.dumps(
                {
                    "tool": f"tracemate-speech {__version__}",
                    "source": path.name,
                    "language_mode": mode,
                    "vad": result.vad,
                    "speech_s": round(result.speech_s, 1),
                    "regions": result.regions,
                    "windows": result.windows,
                    "engines_used": dict(result.engines_used),
                    "segments": [s.to_dict() for s in result.segments],
                },
                ensure_ascii=False,
                indent=1,
            ),
            encoding="utf-8",
        )
        used = ", ".join(f"{k} x{v}" for k, v in result.engines_used.items()) or "no speech found"
        print(
            f"{path.name}: {len(audio) / 16000:.0f} s audio, {result.speech_s:.0f} s speech, "
            f"{result.windows} windows, {len(result.segments)} lines ({used}) -> {out / stem}.txt"
        )
    return 1 if failed else 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="tm-speech", description=__doc__.split("\n\n")[0])
    parser.add_argument("--env-file", default=str(DEFAULT_ENV_FILE), help="KEY=VALUE file (default: worker .env)")
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("transcribe", help="transcribe local recordings")
    p.add_argument("files", nargs="+")
    p.add_argument("--out", required=True, help="output folder (keep it outside Git)")
    p.add_argument("--name", help="output name when transcribing one file (default: the file name)")
    p.add_argument("--language", default="ar", choices=MODES)
    p.add_argument("--engines", help="comma-separated engine chain (default: TM_SPEECH_ENGINES)")
    p.add_argument("--vocabulary", help="names and technical terms, comma-separated")
    p.add_argument("--context", help="project name, meeting title, participant names")
    p.add_argument("--vad", choices=("silero", "energy"), help="default: TM_VAD or silero")
    p.add_argument("--no-detector", action="store_true", help="mixed/auto: let the engine detect the language")
    p.set_defaults(func=_transcribe)
    return parser


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    logging.basicConfig(level=logging.WARNING, format="%(levelname)s %(name)s: %(message)s")
    args = build_parser().parse_args(argv)
    load_env_file(args.env_file)
    try:
        return args.func(args)
    except ValueError as e:
        print(f"error: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
