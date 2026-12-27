# Extraction worker

Python package `tracemate_extraction`:

- **Extraction stage** (Task 2.21): a model proposes tasks, decisions, agreements, problems, questions and progress items from numbered transcript lines. Every item cites its evidence lines. The model chain follows the [system architecture](../../docs/architecture/SYSTEM_ARCHITECTURE.md#processing-and-evidence): Groq, then Gemini, then an optional local Ollama model. [ADR 020](../../docs/decisions/020-extraction-stage.md)
- **Code checks** (Task 2.22): evidence lines must exist, owners must be meeting members and deadlines are computed in code from the spoken words. Repeats merge only for the same owner and the same important words and numbers, and the deadline said last is kept. Items without valid evidence are marked `unclear`.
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

| Variable             | Default                                                                                                                                                                    |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GROQ_API_KEY`       | none: Groq models are skipped with a warning                                                                                                                               |
| `GEMINI_API_KEY`     | none: Gemini models are skipped with a warning                                                                                                                             |
| `TM_LLM_CHAIN`       | `groq:openai/gpt-oss-120b`, `groq:qwen/qwen3.8-27b`, `groq:openai/gpt-oss-20b`, `gemini:gemini-2.5-flash`, `gemini:gemini-flash-latest`, `gemini:gemini-flash-lite-latest` |
| `TM_LLM_OLLAMA`      | `0`. `1` adds `ollama:qwen2.5:7b` at the end of the default chain                                                                                                          |
| `OLLAMA_BASE_URL`    | `http://localhost:11434/v1`                                                                                                                                                |
| `TM_LLM_CHUNK_CHARS` | `12000`: longer transcripts are sent in parts and the parts' items are merged                                                                                              |

### Output item

Field names follow the Task 2.20 label format, so a run can be scored directly.

| Field                      | Meaning                                                                                                 |
| -------------------------- | ------------------------------------------------------------------------------------------------------- |
| `type`, `title`            | One of the six types. The title is in the meeting language, and a task's names only the work            |
| `owner`                    | A member name exactly as in the member list, or `null`. Only tasks and progress have one                |
| `ownerMention`             | A responsible person named who is not a member, kept for the reviewer                                   |
| `deadline`, `deadlineText` | Tasks only. The date computed in code and the words as spoken                                           |
| `progressStatus`           | Progress only: `in_progress`, `blocked`, `done` or `null`. The API suggests it on the owner's open task |
| `evidenceLines`            | Transcript line numbers that exist in this meeting                                                      |
| `status`                   | `proposed`, or `unclear` when no valid evidence line is left                                            |
| `flags`                    | What the reviewer should check, below                                                                   |
| `aiOriginal`               | The model's own JSON for the item, kept for review                                                      |

| Flag                       | Meaning                                                                |
| -------------------------- | ---------------------------------------------------------------------- |
| `no_evidence`              | No cited line exists. The item is `unclear`                            |
| `evidence_lines_dropped`   | Some cited lines do not exist and were removed                         |
| `owner_not_member`         | The named owner is not a meeting member. See `ownerMention`            |
| `owner_missing`            | A task with nobody named                                               |
| `deadline_changed`         | Repeats of the task had different deadlines. The one said last is kept |
| `deadline_vague`           | "next week", "soon": no date                                           |
| `deadline_unresolved`      | The code cannot read the deadline words: no date                       |
| `deadline_not_in_evidence` | The deadline words are not in the cited lines                          |
| `deadline_in_past`         | The date is before the meeting                                         |

### Deadlines

The model copies the deadline words. `dates.py` computes the date from the meeting date, so no date arithmetic is left to the model (FR-029). A named date wins over a weekday, and when the two disagree ("الخميس 17 سبتمبر" heard for "الخميس 17 ديسمبر") the reviewer picks the date. When repeats of one task have different deadlines, the one said last in the meeting wins and the task gets `deadline_changed`; when that one is not clear, there is no date. Try a phrase with `tm-extract date "بعد بكرة" --meeting-date 2026-12-13`.

| Words                                                                     | Date                                                                                                     |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| today, النهارده / tomorrow, بكرة / بعد بكرة                               | meeting day / +1 / +2                                                                                    |
| in 3 days, كمان يومين, خلال تلات أيام, two weeks from today               | + that many days, weeks or months; hours count only as whole days (48 hours = 2 days)                    |
| Thursday, next Thursday, يوم الخميس, الخميس الجاي                         | the next Thursday after the meeting day; the same weekday is +7                                          |
| Thursday next week, الخميس الأسبوع الجاي                                  | that weekday in the week starting next Sunday                                                            |
| الخميس بعد الجاي, the Monday after next                                   | one week after the next one                                                                              |
| الحد, الاتنين, التلات, الاربع                                             | Sunday to Wednesday; not "الحد الأقصى" (limit), "الاتنين دول" (both) or "التلات ملفات" (the three files) |
| end of the week, آخر الأسبوع / end of next week, آخر الأسبوع الجاي        | the coming Thursday, the end of the Egyptian work week / the Thursday of next week                       |
| start of the week, أول الأسبوع                                            | the coming Sunday                                                                                        |
| end of the month, آخر الشهر / آخر يناير / آخر السنة                       | the last day of that month or year                                                                       |
| the 20th, يوم 20, يوم خمسة, 20/12, December 20                            | that date, in the next month or year if it has passed; a year that is said is kept                       |
| يوم 20 الشهر الجاي, the 20th of next month                                | that day in the next month                                                                               |
| سبعتاشر ديسمبر, ثمانية عشر ديسمبر, واحد وعشرين ديسمبر                     | a day spoken in words before a month name: that date                                                     |
| الخميس 17 ديسمبر, Thursday December 17                                    | the date; when its weekday is another day, no date (`deadline_unresolved`)                               |
| the day before Thursday, قبل الخميس بيوم, a week from Thursday            | counted from that day; no date when the result is before the meeting                                     |
| from Sunday to Thursday, من الأحد للخميس                                  | the last day                                                                                             |
| الخميس مش الجمعة, not after Sunday                                        | Thursday / Sunday                                                                                        |
| end of day, آخر اليوم                                                     | the meeting day, or the other day that is named ("end of day Thursday")                                  |
| by 3 pm, by 3, الساعة 3, within 5 hours                                   | a clock time alone: no date (`deadline_unresolved`)                                                      |
| الخميس أو الجمعة, between Sunday and Tuesday, every Thursday              | more than one day: no date (`deadline_unresolved`)                                                       |
| not before Sunday, after tomorrow, بعد الخميس, a few days before Thursday | only a starting point or an unclear count: no date (`deadline_unresolved`)                               |
| next week, soon, later, الأسبوع الجاي, قريب, بعدين                        | no date (`deadline_vague`)                                                                               |

## Summarize a meeting

`summary.summarize(meeting, chain, language="auto")` returns a `MeetingSummary` with an overview, topics and next steps. `language` is `ar`, `en` or `auto`. `auto` counts Arabic and English letters in the transcript, and Arabic wins a tie. Transcripts longer than `chunk_chars` (default 12,000) are sent in parts, with one model call per part. When more than one part has content, a final call combines the part summaries, so topics and next steps do not repeat. It may cite only lines that the parts cited, and every topic and next step of the parts must keep at least one of its lines, in the topics or the next steps where it was. A reply that breaks this is asked for once more, then the next model answers. If none is usable, the part summaries stay one after the other. A topic or next step without a cited line that exists in the meeting is dropped. Each reply must be written in the requested language: at least half of the words for English, and a quarter for Arabic, which keeps names and technical terms in English. The overview, the topics and the next steps are checked apart, and a topic summary or next step of four words or more needs at least one word in the language. A reply in the wrong language is asked for once more, then the next model answers. A change made later in the meeting replaces what was said before, and work nobody took is written as having no owner yet; these are prompt rules, not code checks. The prompt version is `tm-summary-4`. `tm-extract summarize` runs it as a pipeline stage ([below](#run-the-summary-as-a-pipeline-stage)). `summary.translate(summary, chain, language)` writes a finished summary in the other language with one call. It keeps the same topics and next steps, in the same order, with the same evidence lines, and a reply that adds or loses one is refused. The tests use scripted replies.

## English words in Arabic letters

`tm-extract respell` finds English words that the speech engine wrote in Arabic letters and writes them in English letters ([ADR 044](../../docs/decisions/044-english-words.md)). The speech worker runs it on every new transcript before it is published. It reads `{"lines": [{"line": 1, "text": "..."}], "vocabulary": "..."}` on stdin and prints the changed lines as JSON. To try it on a file (macOS, Linux or Windows `cmd`):

```bash
tm-extract respell < lines.json
```

A chat model only names the words. The code makes each change, and only when the words stand in that line and the English sounds like them, so a translation is refused. The model may name a word with another article than the line has (`الموبايل` for `بالموبايل`); the line keeps its own. Lines that no model checked are counted in `unreadLines` and stay as they are. The input and output hold transcript text: keep them outside Git.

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

Counts are summed over meetings before dividing. A second table gives precision, recall and F1 per type. `--out` writes `summary.csv`, `types.csv`, `meetings.csv`, `summary.md` and `run.json`, which hold numbers only. `--details` prints missed, extra and partly wrong items on screen only, because they contain transcript text. Report the dataset, the prompt version (`tm-extract-6`) and the models from `run.json` with every score.

## Synthetic example

`examples/synthetic/` holds the six invented meetings and labels from Task 2.20. `model-replies/` holds invented model replies with deliberate mistakes: a missed question, a repeated task, a line that does not exist, an owner spelled differently from the member list, an item without evidence and a wrong owner. `predictions/example-model/` is the extraction stage run over those replies, and the tests keep it in step. Score it with:

```sh
tm-extract validate examples/synthetic/manifest.json
tm-extract score examples/synthetic/manifest.json --predictions examples/synthetic/predictions --details
```

These numbers show how the checks and the scoring react. They are not a model measurement.

## Processing jobs

A worker that runs processing jobs claims them from the API's private worker API and never touches PostgreSQL, Redis or the audio volume. The route contract, lease rules and a Python example are in [docs/api/WORKER_API.md](../../docs/api/WORKER_API.md) ([ADR 030](../../docs/decisions/030-processing-jobs.md)).

### Run as a pipeline stage

`tm-extract stage` runs the extracting stage of one job that a worker has already claimed ([ADR 035](../../docs/decisions/035-extraction-publishing-and-duplicates.md)). The claim loop (`tm-speech work`, Task 3.11) runs it, and `tm-extract summarize` for the summarizing stage.

```bash
tm-extract stage --api http://127.0.0.1:3001 --job <job id> --worker-id <claim name> --fencing-token <n>
```

Set `WORKER_API_TOKEN` in the environment or the worker `.env`, never on the command line. The command:

1. Reads the job's checkpoints. A completed stage needs nothing more.
2. Starts the stage, reads the sealed transcript (`/transcript`) and runs the extractor. The speakers are the members, and the meeting date is the first session's UTC date unless `--meeting-date` is given. `--language` sets the language of the titles. The default `auto` gives a mainly English meeting English titles, by the rule that picks its main summary, and any other meeting Arabic titles that keep the English words (`mixed`). Each title is then written in the other language too (`titles`), so every reader sees the one they chose ([ADR 041](../../docs/decisions/041-summary-language.md#titles-in-both-languages-2026-12-27)). If no model answers, the items keep one title.
3. Saves the checked items as the stage checkpoint, then publishes them (`PUT .../stages/extracting/items`) and completes the stage.

A retry after a crash publishes the saved items without calling a model again. 429, 503 and connection errors are retried up to five times with `Retry-After` or backoff. A lost lease or a refused token stops at once (exit code 3). When no model answers, the job fails with `extraction_unavailable` (exit code 4). The raw model answer (`aiOriginal`) is never sent. The [pipeline tests](tests/test_pipeline.py) use a fake worker API and scripted models.

### Run the summary as a pipeline stage

`tm-extract summarize` runs the summarizing stage of a claimed job in the same way ([ADR 033](../../docs/decisions/033-results-persistence.md#summary-publishing-unassigned)).

```bash
tm-extract summarize --api http://127.0.0.1:3001 --job <job id> --worker-id <claim name> --fencing-token <n> [--language auto]
```

It reads the checkpoints (a completed stage needs nothing more), starts the stage, reads the sealed transcript, writes the main summary with `summarize()` and publishes it (`PUT .../stages/summarizing/summary`), translates it with `translate()` and publishes that too, then completes the stage, which seals both ([ADR 041](../../docs/decisions/041-summary-language.md)). `--language` names the main one: `auto` (default, the meeting's main language), `ar` or `en`. An empty transcript publishes empty summaries without a model call. A model that keeps writing in the wrong language counts as not answering. When no model answers for the second language, the main summary is kept alone and the stage still completes. A lost lease or a refused token exits with code 3. When no model answers for the main summary, the job fails with `summary_unavailable` (exit code 4). The speech worker runs this command for the `summarizing` stage.
