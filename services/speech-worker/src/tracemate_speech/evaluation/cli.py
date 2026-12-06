"""tm-speech-eval: prepare a labelled speech set and score speech-to-text output.

tm-speech-eval init     <audio folder> --manifest <dataset>/manifest.json --name <dataset name>
tm-speech-eval validate <dataset>/manifest.json
tm-speech-eval score    <dataset>/manifest.json --hypotheses <folder> [--out results/] [--confusions 20]
"""

from __future__ import annotations

import argparse
import sys
from collections import Counter
from pathlib import Path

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


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="tm-speech-eval", description=__doc__.split("\n\n")[0])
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
    args = build_parser().parse_args(argv)
    try:
        return args.func(args)
    except (DatasetError, FileNotFoundError, ValueError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
