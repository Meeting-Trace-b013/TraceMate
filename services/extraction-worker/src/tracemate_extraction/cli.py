"""tm-extract: extract evidence-linked meeting items and score them against labels.

tm-extract validate <set>/manifest.json
tm-extract extract  <transcript.json> --meeting-date 2026-12-07 --members "Sara, Omar" [--language ar] --out items.json
tm-extract run      <set>/manifest.json --runs <folder> [--chain groq:openai/gpt-oss-120b] [--label name]
tm-extract score    <set>/manifest.json --predictions <folder> [--out results/] [--details]
tm-extract stage    --api http://127.0.0.1:3001 --job <id> --worker-id <name> --fencing-token <n>
tm-extract summarize --api http://127.0.0.1:3001 --job <id> --worker-id <name> --fencing-token <n> [--language auto]
tm-extract respell  < lines.json > respelled.json

Item files contain transcript-derived titles: keep real ones outside Git. Score results are numbers only.
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import sys
from collections import Counter
from pathlib import Path

from .config import DEFAULT_ENV_FILE, build_chain, chain_spec, load_env_file
from .dates import resolve_deadline
from .english_words import MAX_TOKENS, respell
from .evaluation.run import default_label, run_dataset
from .evaluation.score import load_predictions, markdown_tables, match_items, score_dataset, write_results
from .extract import CHUNK_CHARS, Extractor
from .meeting import LANGUAGES, DatasetError, Meeting, load_manifest, load_transcript, parse_date, read_json
from .pipeline import ApiError, LeaseLost, WorkerApi, run_extracting_stage, run_summarizing_stage
from .validate import check_labels

# Exit code of ``stage`` and ``summarize`` when no model answered and the job is already failed with its
# public code, so the speech worker does not fail it again.
JOB_FAILED = 4


def _configure_output() -> None:
    # Windows consoles default to a legacy code page; Arabic must still print.
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")


def _chunk_chars() -> int:
    try:
        return int(os.environ.get("TM_LLM_CHUNK_CHARS") or CHUNK_CHARS)
    except ValueError:
        return CHUNK_CHARS


def _cmd_validate(args: argparse.Namespace) -> int:
    dataset = load_manifest(args.manifest)
    problems: list[str] = []
    items = 0
    for ref in dataset.meetings:
        try:
            meeting = ref.load()
            labels = ref.expected()
        except DatasetError as e:
            problems.append(str(e))
            continue
        if ref.labels:
            head = read_json(ref.labels)
            if head.get("meetingId") not in (None, ref.id):
                problems.append(f"{ref.id}: labels meetingId is {head.get('meetingId')!r}")
            if head.get("meetingDate") not in (None, ref.meeting_date):
                problems.append(f"{ref.id}: labels meetingDate differs from the manifest")
            if head.get("members") not in (None, ref.members):
                problems.append(f"{ref.id}: labels members differ from the manifest")
        if ref.language not in LANGUAGES:
            problems.append(f"{ref.id}: language must be one of {', '.join(LANGUAGES)}")
        items += len(labels)
        problems += check_labels(labels, meeting)
    for p in problems:
        print(f"error: {p}")
    by_lang = Counter(m.language for m in dataset.meetings)
    print(
        f"{dataset.name}: {len(dataset.meetings)} meetings "
        f"({', '.join(f'{k} {v}' for k, v in sorted(by_lang.items()))}), {items} expected items, "
        f"{len(problems)} errors"
    )
    return 1 if problems else 0


def _cmd_extract(args: argparse.Namespace) -> int:
    members = [m.strip() for m in (args.members or "").split(",") if m.strip()]
    meeting = Meeting(
        id=Path(args.transcript).stem,
        meeting_date=parse_date(args.meeting_date, "--meeting-date"),
        members=members,
        lines=load_transcript(Path(args.transcript)),
        language=args.language,
        title=args.title or "",
    )
    result = Extractor(build_chain(args.chain), _chunk_chars()).run(meeting)
    Path(args.out).parent.mkdir(parents=True, exist_ok=True)
    Path(args.out).write_text(json.dumps(result.to_dict(), ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    flagged = sum(1 for i in result.items if i.flags)
    print(
        f"{meeting.id}: {len(result.items)} items ({flagged} flagged for review) in {result.seconds:.0f} s "
        f"by {', '.join(result.models)}. Saved {args.out} (contains transcript text: keep it outside Git)."
    )
    return 0


def _cmd_run(args: argparse.Namespace) -> int:
    dataset = load_manifest(args.manifest)
    spec = args.chain or chain_spec(os.environ)
    extractor = Extractor(build_chain(spec), _chunk_chars())
    label = args.label or default_label(spec)
    print(f"== {label}  (models {', '.join(extractor.chain.names)})")
    run = run_dataset(dataset, extractor, args.runs, label, max_wait_s=args.max_wait, redo=args.redo)
    print(f"\nNext: tm-extract score {args.manifest} --predictions {args.runs} --out <results folder>")
    if run.failed:
        print(f"{label}: {len(run.failed)} meetings not finished. Run the same command again later to continue.")
        return 1
    return 0


def _cmd_score(args: argparse.Namespace) -> int:
    dataset = load_manifest(args.manifest)
    results = score_dataset(dataset, args.predictions, args.labels)
    if not results:
        print(f"No configuration folders in {args.predictions}.")
        return 1
    print(markdown_tables(results))
    for r in results:
        if r.missing:
            print(f"{r.label}: missing predictions for {', '.join(r.missing)} (not comparable)")
    if args.details:
        print("Unmatched and partly wrong items. On screen only; contains transcript text.")
        for r in results:
            print(f"\n{r.label}")
            for ref in dataset.meetings:
                file = Path(args.predictions) / r.label / f"{ref.id}.json"
                if not file.is_file():
                    continue
                expected, predicted = ref.expected(), load_predictions(file)
                pairs = match_items(expected, predicted)
                hit_e, hit_p = {i for i, _ in pairs}, {j for _, j in pairs}
                for i, e in enumerate(expected):
                    if i not in hit_e:
                        print(f"  {ref.id} missed   {e.get('type')}: {e.get('title')} {e.get('evidenceLines')}")
                for j, p in enumerate(predicted):
                    if j not in hit_p:
                        print(f"  {ref.id} extra    {p.get('type')}: {p.get('title')} {p.get('evidenceLines')}")
                for i, j in pairs:
                    e, p = expected[i], predicted[j]
                    if e.get("owner") != p.get("owner") or e.get("deadline") != p.get("deadline"):
                        print(
                            f"  {ref.id} differs  {e.get('type')}: {e.get('title')} | owner {e.get('owner')} -> "
                            f"{p.get('owner')}, deadline {e.get('deadline')} -> {p.get('deadline')}"
                        )
    if args.out:
        out = write_results(args.out, dataset, results)
        print(f"\nSaved summary.csv, types.csv, meetings.csv, summary.md and run.json in {out} (numbers only).")
    return 0


def _cmd_date(args: argparse.Namespace) -> int:
    r = resolve_deadline(args.words, parse_date(args.meeting_date, "--meeting-date"))
    print(f"{r.date.isoformat() if r.date else '-'}  ({r.kind}{', ' + r.rule if r.rule else ''})")
    return 0


def _cmd_stage(args: argparse.Namespace) -> int:
    token = os.environ.get("WORKER_API_TOKEN", "")
    if len(token) < 32:
        print("error: set WORKER_API_TOKEN (at least 32 characters) in the environment or the .env file.")
        return 2
    api = WorkerApi(args.api, token, args.worker_id, args.fencing_token)
    day = parse_date(args.meeting_date, "--meeting-date") if args.meeting_date else None
    try:
        outcome = run_extracting_stage(
            api, args.job, Extractor(build_chain(args.chain), _chunk_chars()), meeting_date=day, language=args.language
        )
    except LeaseLost as e:
        print(f"{args.job}: stopped, this worker no longer holds the job ({e.code}).")
        return 3
    except ApiError as e:
        print(f"{args.job}: the worker API refused the stage ({e.status} {e.code}).")
        return 1
    if outcome.status == "failed":
        print(f"{args.job}: no extraction model answered. The job was failed with extraction_unavailable.")
        return JOB_FAILED
    if outcome.status == "already_complete":
        print(f"{args.job}: the extracting stage is already complete. Nothing to do.")
        return 0
    counts = ", ".join(f"{k} {v}" for k, v in (outcome.summary or {}).items() if k != "jobId")
    reused = " from the saved checkpoint" if outcome.reused_checkpoint else ""
    print(f"{args.job}: published {outcome.item_count} items{reused} ({counts}). The stage is complete.")
    return 0


def _cmd_summarize(args: argparse.Namespace) -> int:
    token = os.environ.get("WORKER_API_TOKEN", "")
    if len(token) < 32:
        print("error: set WORKER_API_TOKEN (at least 32 characters) in the environment or the .env file.")
        return 2
    api = WorkerApi(args.api, token, args.worker_id, args.fencing_token)
    try:
        outcome = run_summarizing_stage(api, args.job, build_chain(args.chain), language=args.language)
    except LeaseLost as e:
        print(f"{args.job}: stopped, this worker no longer holds the job ({e.code}).")
        return 3
    except ApiError as e:
        print(f"{args.job}: the worker API refused the stage ({e.status} {e.code}).")
        return 1
    if outcome.status == "failed":
        print(f"{args.job}: no summary model answered. The job was failed with summary_unavailable.")
        return JOB_FAILED
    if outcome.status == "already_complete":
        print(f"{args.job}: the summarizing stage is already complete. Nothing to do.")
        return 0
    if (outcome.result or {}).get("withheld"):
        print(f"{args.job}: the summary was withheld after a withdrawal. The stage is complete.")
        return 0
    languages = f"{outcome.language} and {outcome.other_language}" if outcome.other_language else outcome.language
    print(
        f"{args.job}: published the summary in {languages} "
        f"({outcome.topics} topics, {outcome.next_steps} next steps). The stage is complete."
    )
    return 0


def _cmd_respell(args: argparse.Namespace) -> int:
    """JSON in and out, so the speech worker can correct lines that are not published yet. Bytes in and
    ASCII out: the encoding of a Windows console or pipe never touches the Arabic text."""
    try:
        data = json.loads(sys.stdin.buffer.read())
        lines = [(int(x["line"]), str(x["text"])) for x in data["lines"]]
        vocabulary = str(data.get("vocabulary") or "")
    except (ValueError, KeyError, TypeError, AttributeError) as e:
        raise ValueError(f"respell reads {{'lines': [{{'line', 'text'}}]}} on stdin ({type(e).__name__})") from None
    result = respell(lines, build_chain(args.chain, max_tokens=MAX_TOKENS), vocabulary)
    changed = [{"line": number, "text": text} for number, text in result.texts.items()]
    print(json.dumps({"lines": changed, "words": result.words, "unreadLines": result.unread, "models": result.models}))
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="tm-extract", description=__doc__.split("\n\n")[0])
    parser.add_argument("--env-file", default=str(DEFAULT_ENV_FILE), help="KEY=VALUE file (default: worker .env)")
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("validate", help="check a labelled set (evidence lines, owners, dates)")
    p.add_argument("manifest")
    p.set_defaults(func=_cmd_validate)

    p = sub.add_parser("extract", help="extract items from one transcript")
    p.add_argument("transcript", help='JSON list of {"line", "speaker", "text"}')
    p.add_argument("--meeting-date", required=True, help="local meeting date, e.g. 2026-12-07")
    p.add_argument("--members", required=True, help="comma-separated member names")
    p.add_argument("--language", default="mixed", choices=LANGUAGES, help="language of the titles")
    p.add_argument("--title", help="meeting title")
    p.add_argument("--chain", help="model specs, best first (default: TM_LLM_CHAIN or the standard chain)")
    p.add_argument("--out", required=True, help="output JSON file")
    p.set_defaults(func=_cmd_extract)

    p = sub.add_parser("run", help="extract every meeting of a labelled set (evaluation)")
    p.add_argument("manifest")
    p.add_argument("--runs", required=True, help="output folder; one sub-folder per configuration")
    p.add_argument("--chain", help="one model to benchmark it alone, or a chain (default: standard chain)")
    p.add_argument("--label", help="folder name for this configuration")
    p.add_argument("--max-wait", type=float, default=300.0, help="wait up to this many seconds on a rate limit")
    p.add_argument("--redo", action="store_true", help="extract again meetings that are already done")
    p.set_defaults(func=_cmd_run)

    p = sub.add_parser("score", help="score extracted items against the labels")
    p.add_argument("manifest")
    p.add_argument("--predictions", required=True, help="folder with one sub-folder of item files per configuration")
    p.add_argument("--labels", nargs="+", help="only these configuration folders")
    p.add_argument("--out", help="folder for numbers-only result files")
    p.add_argument("--details", action="store_true", help="print missed, extra and partly wrong items")
    p.set_defaults(func=_cmd_score)

    p = sub.add_parser("stage", help="run the extracting stage of one claimed job through the worker API")
    p.add_argument("--api", required=True, help="private worker API origin, e.g. http://127.0.0.1:3001")
    p.add_argument("--job", required=True, help="processing job ID")
    p.add_argument("--worker-id", required=True, help="the worker name used for the claim")
    p.add_argument("--fencing-token", required=True, type=int, help="the fencing token of the claim")
    p.add_argument("--meeting-date", help="local meeting date (default: date of the first recording session)")
    p.add_argument(
        "--language",
        default="auto",
        choices=("auto", *LANGUAGES),
        help="language of the titles (auto: English for a mainly English meeting, otherwise mixed)",
    )
    p.add_argument("--chain", help="model specs, best first (default: TM_LLM_CHAIN or the standard chain)")
    p.set_defaults(func=_cmd_stage)

    p = sub.add_parser("summarize", help="run the summarizing stage of one claimed job through the worker API")
    p.add_argument("--api", required=True, help="private worker API origin, e.g. http://127.0.0.1:3001")
    p.add_argument("--job", required=True, help="processing job ID")
    p.add_argument("--worker-id", required=True, help="the worker name used for the claim")
    p.add_argument("--fencing-token", required=True, type=int, help="the fencing token of the claim")
    p.add_argument(
        "--language", default="auto", choices=("auto", "ar", "en"), help="main summary language (auto: the meeting's)"
    )
    p.add_argument("--chain", help="model specs, best first (default: TM_LLM_CHAIN or the standard chain)")
    p.set_defaults(func=_cmd_summarize)

    p = sub.add_parser("respell", help="write English words that stand in Arabic letters in English letters (stdin)")
    p.add_argument("--chain", help="model specs, best first (default: TM_LLM_CHAIN or the standard chain)")
    p.set_defaults(func=_cmd_respell)

    p = sub.add_parser("date", help="show how deadline words resolve, e.g. tm-extract date بكرة --meeting-date ...")
    p.add_argument("words")
    p.add_argument("--meeting-date", required=True)
    p.set_defaults(func=_cmd_date)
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
