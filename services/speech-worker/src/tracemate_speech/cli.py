"""tm-speech: run the speech stage on local recordings.

  tm-speech transcribe <audio files...> --out <folder> [--language ar|en|mixed|auto]
                       [--engines groq:whisper-large-v3,local] [--vocabulary "TraceMate, backend"]
  tm-speech timeline <manifest.json> --tracks <folder> --out <timeline.json> [--transcript <lines.json>]
  tm-speech work [--once] [--api http://127.0.0.1:3001] [--engines ...] [--language ar] [--allow-providers]

transcribe writes, for each file, <name>.txt (plain text, input for tm-speech-eval score) and
<name>.json (segments with track times, language, confidence and engine). timeline merges the
<sessionId>.json files of one meeting into one timeline on server time (Tasks 3.13 and 3.14).
work claims processing jobs from the private worker API and runs them (Task 3.11).
Transcript text is written only to the output files, never printed or logged. Keep them outside Git.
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
from .config import DEFAULT_ENV_FILE, build_detector, build_engines, load_env_file
from .language import MODES, needs_detection, normalize_mode
from .runner import JobRunner, extraction_command, respell_command
from .stage import AllEnginesUnavailable, SpeechSettings, SpeechStage
from .timeline import TimelineError, build_timeline, parse_manifest
from .vad import make_vad
from .work import default_scratch, extract_command, job_settings, new_worker_id, third_party, work_loop
from .worker_api import WorkerApi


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


def _read_json(path: Path, what: str):
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        raise ValueError(f"{what} not found: {path}") from None
    except json.JSONDecodeError as e:
        raise ValueError(f"{what} is not valid JSON: {path} ({e.msg})") from None


def _timeline(args: argparse.Namespace) -> int:
    try:
        sessions = parse_manifest(_read_json(Path(args.manifest), "manifest"))
    except TimelineError as e:
        raise ValueError(f"manifest: {e}") from None
    tracks = Path(args.tracks)
    segments = {}
    for session in sessions:
        file = tracks / f"{session.session_id}.json"
        if file.is_file():
            data = _read_json(file, "track")
            segments[session.session_id] = data.get("segments", []) if isinstance(data, dict) else data
    missing = [s.session_id for s in sessions if s.session_id not in segments]
    if missing and not args.allow_missing:
        raise ValueError(f"no track file for {len(missing)} session(s): {', '.join(missing)} (or use --allow-missing)")
    try:
        timeline = build_timeline(sessions, segments)
    except TimelineError as e:
        raise ValueError(str(e)) from None
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(timeline.to_dict(), ensure_ascii=False, indent=1), encoding="utf-8")
    if args.transcript:
        lines = Path(args.transcript)
        lines.parent.mkdir(parents=True, exist_ok=True)
        lines.write_text(json.dumps(timeline.transcript(), ensure_ascii=False, indent=1), encoding="utf-8")
    counts = timeline.counts()
    flags = ", ".join(f"{k} {v}" for k, v in counts.items() if k not in ("lines", "kept")) or "no flags"
    print(
        f"{len(sessions)} sessions ({len(missing)} without a track), {counts['lines']} lines, "
        f"{counts['kept']} kept for extraction ({flags}) -> {out}"
    )
    return 0


def _work(args: argparse.Namespace) -> int:
    env = os.environ
    token = env.get("WORKER_API_TOKEN", "")
    if len(token) < 32:
        raise ValueError("set WORKER_API_TOKEN (at least 32 characters) in the environment or the .env file")
    normalize_mode(args.language or env.get("TM_SPEECH_LANGUAGE"))  # a bad setting stops here, not in a job
    engines = build_engines(args.engines)
    remote = third_party(engines)
    allowed = args.allow_providers or env.get("TM_ALLOW_PROVIDERS", "") == "1"
    if remote and not allowed:
        raise ValueError(
            f"the chain sends audio to third-party providers ({', '.join(remote)}). Until the consent notice "
            "names them (ADR 030, D7), add --allow-providers only for recordings of team members who know "
            "about it or synthetic content, or use --engines local"
        )
    # Each job brings its project's language, so the detector is always ready. Its model loads on first use.
    detector = None if args.no_detector else build_detector()
    stage = SpeechStage(engines, make_vad(args.vad or env.get("TM_VAD", "silero")), detector)

    def transcribe(audio, project):
        settings = job_settings(project, args.language, args.vocabulary, env)
        return [s.to_dict() for s in stage.run(audio, settings).segments]

    api_url = (args.api or env.get("WORKER_API_URL") or "http://127.0.0.1:3001").rstrip("/")
    api = WorkerApi(api_url, token, new_worker_id())
    scratch = Path(args.scratch or env.get("TM_WORKER_SCRATCH") or default_scratch())
    tm_extract = extract_command(args.extract_command or env.get("TM_EXTRACT_COMMAND"))
    extract = extraction_command(api_url, tm_extract)
    summarize = extraction_command(api_url, tm_extract, "summarize")
    respell = respell_command(tm_extract, args.vocabulary)
    runner = JobRunner(api, transcribe, extract, scratch, summarize, respell=respell)
    print(
        f"Worker {api.worker_id} | API {api_url} | engines: {', '.join(e.name for e in engines)} | "
        f"VAD: {stage.vad.name} | language: {args.language or 'from each project'}"
    )
    try:
        return work_loop(api, runner, once=args.once, poll_s=args.poll_seconds)
    except KeyboardInterrupt:
        print("Stopped. A job in progress returns to the queue when its lease ends.")
        return 0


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
    p = sub.add_parser("timeline", help="merge a meeting's transcribed tracks into one timeline")
    p.add_argument("manifest", help="the job manifest (worker API format)")
    p.add_argument("--tracks", required=True, help="folder with one <sessionId>.json from tm-speech transcribe")
    p.add_argument("--out", required=True, help="timeline JSON to write (keep it outside Git)")
    p.add_argument("--transcript", help="also write the lines for extraction ({line, speaker, text})")
    p.add_argument("--allow-missing", action="store_true", help="sessions without a track file are left out")
    p.set_defaults(func=_timeline)
    p = sub.add_parser("work", help="claim processing jobs from the worker API and run them")
    p.add_argument("--api", help="private worker API origin (default: WORKER_API_URL or http://127.0.0.1:3001)")
    p.add_argument("--once", action="store_true", help="run at most one job, then exit")
    p.add_argument("--poll-seconds", type=float, default=5.0, help="first wait when no job is queued (max 30)")
    p.add_argument("--engines", help="comma-separated engine chain (default: TM_SPEECH_ENGINES)")
    p.add_argument("--language", choices=MODES, help="speech language for every job (default: the project's setting)")
    p.add_argument("--vocabulary", help="names and technical terms for every job (default: the project's list)")
    p.add_argument("--vad", choices=("silero", "energy"), help="default: TM_VAD or silero")
    p.add_argument("--no-detector", action="store_true", help="mixed/auto: let the engine detect the language")
    p.add_argument("--scratch", help="private audio scratch folder (default: TM_WORKER_SCRATCH)")
    p.add_argument(
        "--extract-command", help="the extraction worker command (default: TM_EXTRACT_COMMAND or tm-extract)"
    )
    p.add_argument(
        "--allow-providers",
        action="store_true",
        help="allow Groq or Cohere for job audio (team members who know about it, or synthetic content)",
    )
    p.set_defaults(func=_work)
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
