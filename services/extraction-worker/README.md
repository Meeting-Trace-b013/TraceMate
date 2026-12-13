# Extraction worker

Python package `tracemate_extraction`:

- **Extraction stage** (Task 2.21): a model proposes tasks, decisions, agreements, problems, questions and progress items from numbered transcript lines. Every item cites its evidence lines. The model chain follows the [system architecture](../../docs/architecture/SYSTEM_ARCHITECTURE.md#processing-and-evidence): Groq, then Gemini, then an optional local Ollama model. [ADR 020](../../docs/decisions/020-extraction-stage.md)
- **Code checks** (Task 2.22): evidence lines must exist, owners must be meeting members and deadlines are computed in code from the spoken words. Repeats merge only for the same owner. Items without valid evidence are marked `unclear`.
- **Meeting summary** (Task 3.16): an overview, topics and next steps in Arabic or English. Every topic and next step cites transcript lines (FR-028).
- **Extraction scoring**: precision, recall and F1 against the [Task 2.20 labels](LABELLING.md), with owner, deadline and evidence accuracy.

Nothing here makes an item official. Every item stays `proposed` or `unclear` until a person reviews it ([ADR 006](../../docs/decisions/006-reviewer-permissions.md)).

## Set up

Python 3.11 or newer. From this folder:

```sh
python -m venv .venv
# Windows: .venv\Scripts\activate    macOS/Linux: source .venv/bin/activate
python -m pip install -e ".[dev]"
python -m pytest
ruff check .
ruff format --check .
```

The tests use scripted model replies and need no key or network.

## Extract items

1. Copy `.env.example` to `.env` in this folder and put your Groq key, and optionally a Gemini key, in it. `.env` is ignored by Git. Never paste keys into issues, pull requests or chat.
2. Extract one transcript (a JSON list of `{"line", "speaker", "text"}`):

   ```sh
   tm-extract extract <transcript.json> --meeting-date 2026-12-07 --members "Sara, Omar, Lina" --language en --out <runs>/items.json
   ```

`--meeting-date` is the local calendar date of the meeting (Africa/Cairo, provisional). `--language` sets the language of the titles: `ar`, `en` or `mixed`. `--chain` overrides the models, for example `--chain groq:openai/gpt-oss-120b` for one model without fallbacks. The output holds transcript-derived titles, so keep it outside Git.

| Variable             | Default                                                                                                                                                                                                                           |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GROQ_API_KEY`       | none: Groq models are skipped with a warning                                                                                                                                                                                      |
| `GEMINI_API_KEY`     | none: Gemini models are skipped with a warning                                                                                                                                                                                    |
| `TM_LLM_CHAIN`       | `groq:openai/gpt-oss-120b`, `groq:qwen/qwen3.8-27b`, `groq:openai/gpt-oss-20b`, `groq:llama-3.3-70b-versatile`, `groq:qwen/qwen3-32b`, `gemini:gemini-2.5-flash`, `gemini:gemini-flash-latest`, `gemini:gemini-flash-lite-latest` |
| `TM_LLM_OLLAMA`      | `0`. `1` adds `ollama:qwen2.5:7b` at the end of the default chain                                                                                                                                                                 |
| `OLLAMA_BASE_URL`    | `http://localhost:11434/v1`                                                                                                                                                                                                       |
| `TM_LLM_CHUNK_CHARS` | `12000`: longer transcripts are sent in parts and the parts' items are merged                                                                                                                                                     |

### Output item

Field names follow the Task 2.20 label format, so a run can be scored directly.

| Field                      | Meaning                                                                                  |
| -------------------------- | ---------------------------------------------------------------------------------------- |
| `type`, `title`            | One of the six types. The title is in the meeting language                               |
| `owner`                    | A member name exactly as in the member list, or `null`. Only tasks and progress have one |
| `ownerMention`             | A responsible person named who is not a member, kept for the reviewer                    |
| `deadline`, `deadlineText` | Tasks only. The date computed in code and the words as spoken                            |
| `evidenceLines`            | Transcript line numbers that exist in this meeting                                       |
| `status`                   | `proposed`, or `unclear` when no valid evidence line is left                             |
| `flags`                    | What the reviewer should check, below                                                    |
| `aiOriginal`               | The model's own JSON for the item, kept for review                                       |

| Flag                       | Meaning                                                     |
| -------------------------- | ----------------------------------------------------------- |
| `no_evidence`              | No cited line exists. The item is `unclear`                 |
| `evidence_lines_dropped`   | Some cited lines do not exist and were removed              |
| `owner_not_member`         | The named owner is not a meeting member. See `ownerMention` |
| `owner_missing`            | A task with nobody named                                    |
| `deadline_vague`           | "next week", "soon": no date                                |
| `deadline_unresolved`      | The code cannot read the deadline words: no date            |
| `deadline_not_in_evidence` | The deadline words are not in the cited lines               |
| `deadline_in_past`         | The date is before the meeting                              |

### Deadlines

The model copies the deadline words. `dates.py` computes the date from the meeting date, so no date arithmetic is left to the model (FR-029). Try a phrase with `tm-extract date "بعد بكرة" --meeting-date 2026-12-13`.

| Words                                              | Date                                                            |
| -------------------------------------------------- | --------------------------------------------------------------- |
| today, النهارده / tomorrow, بكرة / بعد بكرة        | meeting day / +1 / +2                                           |
| in 3 days, كمان يومين, خلال تلات أيام, كمان أسبوع  | + that many days                                                |
| Thursday, next Thursday, يوم الخميس, الخميس الجاي  | the next Thursday after the meeting day; the same weekday is +7 |
| Thursday next week, الخميس الأسبوع الجاي           | that weekday in the week starting next Sunday                   |
| end of the week, آخر الأسبوع                       | the coming Thursday, the end of the Egyptian work week          |
| the 20th, يوم 20, 20/12, December 20               | that date, in the next month or year if it has passed           |
| next week, soon, later, الأسبوع الجاي, قريب, بعدين | no date (`deadline_vague`)                                      |

## Summarize a meeting

`summary.summarize(meeting, chain, language="auto")` returns a `MeetingSummary` with an overview, topics and next steps. `language` is `ar`, `en` or `auto`. `auto` counts Arabic and English letters in the transcript, and Arabic wins a tie. Transcripts longer than `chunk_chars` (default 12,000) are sent in parts, with one model call per part. A topic or next step without a cited line that exists in the meeting is dropped. The prompt version is `tm-summary-1`. There is no `tm-extract` command for summaries yet, and the tests use scripted replies.

## Clean a transcript

`tm-extract cleanup` fixes speech-recognition errors in technical terms before extraction and summaries ([ADR 033](../../docs/decisions/033-transcript-cleanup.md)). A model may only respell misheard words with the project glossary, for example `ستيدجينج سيرفر` → `staging server` or `Aero Handling` → `error handling`. Code checks every line it returns and keeps the original text when the line comes back empty, its word count changes by more than 30% or more than two words, whichever is larger, a new Arabic word appears, or a new English word appears that is neither in the line nor in the glossary.

```sh
tm-extract cleanup <transcript.json> --glossary "seat selection screen, staging server, error handling" --out <runs>/cleaned.json
```

`--glossary-file` reads one term per line. The input is the same `[{"line", "speaker", "text"}]` list as `extract`. Other fields, such as times, are kept unchanged. Each output line has the final `text`, the `original` text, `changed`, and `refused` with the reason the model's version was not used (`empty`, `word_count`, `new_arabic_word`, `new_word`, `missing` or `model_error`). The file also names the prompt version (`tm-cleanup-1`), the models that answered and the glossary. `tm-extract extract` reads the output directly. Parts are about 6,000 characters because the model writes every line back. If the model fails, every line keeps its original text. Write full terms in the glossary, such as `seat selection screen`: a word missing from it is not corrected. The output contains transcript text, so keep it outside Git.

## Evaluate extraction

Real labelled meetings stay **outside the repository** (NFR-003). Write labels by following [LABELLING.md](LABELLING.md).

1. Check the set:

   ```sh
   tm-extract validate <set>/manifest.json
   ```

   The labels must pass the same checks as the model's items: evidence lines exist, owners are members and deadlines are dates on or after the meeting.

2. Run a configuration over every meeting. Use one model to benchmark it alone, or the default chain:

   ```sh
   tm-extract run <set>/manifest.json --runs <runs> --chain groq:openai/gpt-oss-120b
   ```

   Each configuration gets a folder (`groq-openai-gpt-oss-120b`, or `...+fallback` for a chain) with one item file per meeting and a numbers-only `run.json`: models that answered, prompt version, parts, seconds and flag counts. Finished meetings are skipped when the command runs again. A rate limit shorter than `--max-wait` (default 300 s) is waited out. A longer one stops the run and marks the remaining meetings as not attempted. `--redo` extracts everything again.

3. Score:

   ```sh
   tm-extract score <set>/manifest.json --predictions <runs> --out <results>
   ```

A predicted item matches an expected item when both have the same type and share at least one evidence line. Each item matches at most once, the pair with the most evidence overlap first.

| Column          | Meaning                                                                        |
| --------------- | ------------------------------------------------------------------------------ |
| Precision %     | Matched items / predicted items                                                |
| Recall %        | Matched items / expected items                                                 |
| F1 %            | 2 × matched / (predicted + expected)                                           |
| Strict F1 %     | A match also needs the same owner and deadline (both empty counts as the same) |
| Owner acc. %    | Matched items with the same owner                                              |
| Deadline acc. % | Matched tasks with the same deadline                                           |
| Evidence P / R  | Shared lines / predicted lines and / expected lines, over matched items        |

Counts are summed over meetings before dividing. A second table gives precision, recall and F1 per type. `--out` writes `summary.csv`, `types.csv`, `meetings.csv`, `summary.md` and `run.json`, which hold numbers only. `--details` prints missed, extra and partly wrong items on screen only, because they contain transcript text. Report the dataset, the prompt version (`tm-extract-3`) and the models from `run.json` with every score.

## Synthetic example

`examples/synthetic/` holds the six invented meetings and labels from Task 2.20. `model-replies/` holds invented model replies with deliberate mistakes: a missed question, a repeated task, a line that does not exist, an owner spelled differently from the member list, an item without evidence and a wrong owner. `predictions/example-model/` is the extraction stage run over those replies, and the tests keep it in step. Score it with:

```sh
tm-extract validate examples/synthetic/manifest.json
tm-extract score examples/synthetic/manifest.json --predictions examples/synthetic/predictions --details
```

These numbers show how the checks and the scoring react. They are not a model measurement.

## Processing jobs

A worker that runs processing jobs claims them from the API's private worker API and never touches PostgreSQL, Redis or the audio volume. The route contract, lease rules and a Python example are in [docs/api/WORKER_API.md](../../docs/api/WORKER_API.md) ([ADR 030](../../docs/decisions/030-processing-jobs.md)). This package does not call it yet.
