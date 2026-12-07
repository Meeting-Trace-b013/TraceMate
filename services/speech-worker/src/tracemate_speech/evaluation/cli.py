"""tm-speech-eval: prepare a labelled speech set and score speech-to-text output.

tm-speech-eval init     <audio folder> --manifest <dataset>/manifest.json --name <dataset name>
tm-speech-eval validate <dataset>/manifest.json
tm-speech-eval transcribe <dataset>/manifest.json --engine groq:whisper-large-v3 [more engines] --runs <folder>
                         [--language ar|en|mixed|auto] [--vocabulary "..."] [--label name]
tm-speech-eval score    <dataset>/manifest.json --hypotheses <folder> [--out results/] [--confusions 20]
"""

from __future__ import annotations

import argparse
import logging
import os
import sys
from collections import Counter
from pathlib import Path

from ..config import DEFAULT_ENV_FILE, build_detector, build_engines, load_env_file
from ..language import MODES, needs_detection, normalize_mode
from ..stage import SpeechSettings
from ..vad import make_vad
from .benchmark import default_label, run_configuration
from .dataset import DatasetError, init_manifest, load_manifest, read_text, validate
from .normalize import load_equivalences
from .report import markdown_table, score_dataset, write_results


def _configure_output() -> None:
    # Windows consoles default to a legacy code page; Arabic must still print.
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")


def _cmd_init(args: argparse.Namespace) -> int:
    count = init_manifest(args.audio_dir, args.manifest, args.name)
    print(f"Created {args.manifest} with {count} recordings and empty reference files.")
    print("Next: set each recording's language and consent note, then write each reference (LABELLING.md).")
    return 0


def _cmd_validate(args: argparse.Namespace) -> int:
    dataset = load_manifest(args.manifest)
    errors, warnings = validate(dataset, require_audio=not args.allow_missing_audio)
    for w in warnings:
        print(f"warning: {w}")
    for e in errors:
        print(f"error: {e}")
    by_lang = Counter(r.language for r in dataset.recordings)
    print(
        f"{dataset.name}: {len(dataset.recordings)} recordings "
        f"({', '.join(f'{k} {v}' for k, v in sorted(by_lang.items()))}), "
        f"{len(errors)} errors, {len(warnings)} warnings"
    )
    return 1 if errors else 0


def _cmd_score(args: argparse.Namespace) -> int:
    dataset = load_manifest(args.manifest)
    errors, _ = validate(dataset, require_audio=False)
    if errors:
        for e in errors:
            print(f"error: {e}")
        print("Fix the dataset first (tm-speech-eval validate).")
        return 1
    rules = load_equivalences(read_text(Path(args.equivalences))) if args.equivalences else []
    confusions: dict[str, list[tuple[str, str]]] | None = {} if args.confusions else None
    results = score_dataset(dataset, args.hypotheses, args.engines, rules, confusions)
    if not results:
        print(f"No engine folders in {args.hypotheses}.")
        return 1
    print(markdown_table(results))
    for result in results:
        if result.missing:
            print(f"{result.engine}: missing hypotheses for {', '.join(result.missing)} (not comparable)")
    if confusions:
        print("Most frequent errors (reference -> hypothesis). On screen only; contains transcript text.")
        for engine, pairs in confusions.items():
            print(f"\n{engine}")
            for (ref, hyp), n in Counter(pairs).most_common(args.confusions):
                print(f"  {n:4}  {ref or '∅'} -> {hyp or '∅'}")
    if args.out:
        out = write_results(args.out, dataset, results, bool(rules))
        print(f"\nSaved summary.csv, recordings.csv, summary.md and run.json in {out} (numbers only).")
    return 0


def _cmd_transcribe(args: argparse.Namespace) -> int:
    dataset = load_manifest(args.manifest)
    errors, _ = validate(dataset, require_audio=True)
    if errors:
        for e in errors:
            print(f"error: {e}")
        print("Fix the dataset first (tm-speech-eval validate).")
        return 1
    if args.label and len(args.engine) > 1:
        print("error: --label works with one --engine only")
        return 2
    mode = normalize_mode(args.language)
    settings = SpeechSettings(language_mode=mode, vocabulary=args.vocabulary or "", context=args.context or "")
    vad = make_vad(args.vad or os.environ.get("TM_VAD", "silero"))
    detector = build_detector() if needs_detection(mode) and not args.no_detector else None
    failed = False
    for spec in args.engine:
        engines = build_engines(spec)  # one engine, no fallback: every score belongs to one model
        if len(engines) != 1:
            print(f"error: '{spec}' must name exactly one engine")
            return 2
        engine = engines[0]
        label = args.label or default_label(spec, mode, settings.vocabulary)
        print(f"\n== {label}  (engine {engine.name}, VAD {vad.name}, language {mode})")
        run = run_configuration(
            dataset, engine, vad, settings, args.runs, label, detector, max_wait_s=args.max_wait, redo=args.redo
        )
        if run.failed:
            failed = True
            print(f"{label}: {len(run.failed)} recordings not finished. Run the same command again later to continue.")
    print(f"\nNext: tm-speech-eval score {args.manifest} --hypotheses {args.runs} --out <results folder>")
    return 1 if failed else 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="tm-speech-eval", description=__doc__.split("\n\n")[0])
    parser.add_argument("--env-file", default=str(DEFAULT_ENV_FILE), help="KEY=VALUE file (default: worker .env)")
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("init", help="create a manifest and empty references for a folder of recordings")
    p.add_argument("audio_dir")
    p.add_argument("--manifest", required=True, help="path of the manifest.json to create")
    p.add_argument("--name", required=True, help="dataset name, e.g. tm-speech-2026-12")
    p.set_defaults(func=_cmd_init)

    p = sub.add_parser("validate", help="check a labelled set before an evaluation")
    p.add_argument("manifest")
    p.add_argument("--allow-missing-audio", action="store_true", help="text-only check")
    p.set_defaults(func=_cmd_validate)

    p = sub.add_parser("transcribe", help="run engines over every recording (benchmark, Task 2.17)")
    p.add_argument("manifest")
    p.add_argument("--engine", nargs="+", required=True, help="one or more engine specs, each run on its own")
    p.add_argument("--runs", required=True, help="output folder; one sub-folder per configuration")
    p.add_argument("--language", default="ar", choices=MODES)
    p.add_argument("--vocabulary", help="names and technical terms, comma-separated")
    p.add_argument("--context", help="project name, meeting title, participant names")
    p.add_argument("--label", help="folder name for this configuration (one engine only)")
    p.add_argument("--vad", choices=("silero", "energy"), help="default: TM_VAD or silero")
    p.add_argument("--no-detector", action="store_true", help="mixed/auto: let the engine detect the language")
    p.add_argument("--max-wait", type=float, default=300.0, help="wait up to this many seconds on a rate limit")
    p.add_argument("--redo", action="store_true", help="transcribe again recordings that are already done")
    p.set_defaults(func=_cmd_transcribe)

    p = sub.add_parser("score", help="score engines' transcripts against the references")
    p.add_argument("manifest")
    p.add_argument("--hypotheses", required=True, help="folder with one sub-folder of .txt files per engine")
    p.add_argument("--engines", nargs="+", help="only these engine folders")
    p.add_argument("--equivalences", help="predeclared spelling equivalences (variant<TAB>canonical)")
    p.add_argument("--out", help="folder for numbers-only result files")
    p.add_argument("--confusions", type=int, default=0, metavar="N", help="print the N most frequent errors")
    p.set_defaults(func=_cmd_score)
    return parser


def main(argv: list[str] | None = None) -> int:
    _configure_output()
    logging.basicConfig(level=logging.WARNING, format="%(levelname)s %(name)s: %(message)s")
    args = build_parser().parse_args(argv)
    load_env_file(args.env_file)
    try:
        return args.func(args)
    except (DatasetError, FileNotFoundError, ValueError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
