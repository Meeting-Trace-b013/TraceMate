# Speech worker

Python package `tracemate_speech`:

- **Speech stage** (Task 2.19): silence removal with Silero VAD and transcription behind a swappable engine interface, with the Groq and Faster-Whisper fallback chain and quality guards. [ADR 013](../../docs/decisions/013-speech-stage.md)
- **Speech evaluation toolkit** (Task 2.16): the labelled-set format, the predeclared normalization rules and the WER/CER scoring tool used to benchmark speech models (Tasks 2.17 and 2.18).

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

Optional extras:

| Extra   | Adds                                                                                                                               |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `local` | Silero VAD and local Faster-Whisper models (`pip install -e ".[dev,local]"`). A model is downloaded the first time it is used.     |
| `fast`  | `rapidfuzz`, fast alignment of long recordings. Without it a pure-Python aligner gives the same edit distances. Included in `dev`. |

Without `local`, the stage uses an energy-based speech detector and only the Groq engines.

## Run the speech stage

1. Copy `.env.example` to `.env` in this folder and put your keys in it: `GEMINI_API_KEY`, `COHERE_API_KEY` and `GROQ_API_KEY`. An engine without a key is skipped. `.env` is ignored by Git. Never paste keys into issues, pull requests or chat.
2. Transcribe recordings:

   ```sh
   tm-speech transcribe <recording.flac> [more files] --out <runs>/<label> --language ar --vocabulary "TraceMate, backend, Groq"
   ```

   `--language` is the project speech language: `ar` (default), `en`, `mixed` or `auto`. For meetings that mix Arabic and English, use `--language auto` with `--vocabulary` ([ADR 031](../../docs/decisions/031-speech-language-approach.md)). `--engines` overrides the chain, for example `--engines groq:whisper-large-v3` to benchmark one engine without fallbacks, or `--engines local:small`. `--engines placeholder` runs the whole stage without any model.

Each recording produces `<name>.txt`, which `tm-speech-eval score` reads, and `<name>.json` with every line's track time, language, confidence and engine. The tool prints counts only. Keep the output folder outside Git because it contains transcript text.

| Engine spec                   | Meaning                                                                                      |
| ----------------------------- | -------------------------------------------------------------------------------------------- |
| `groq:whisper-large-v3`       | Groq cloud Whisper (needs `GROQ_API_KEY`). Skipped with a warning when the key is not set    |
| `groq:whisper-large-v3-turbo` | Faster Groq model with its own rate limits                                                   |
| `cohere` or `cohere:<model>`  | Cohere Transcribe, default `cohere-transcribe-arabic-07-2026` (needs `COHERE_API_KEY`)       |
| `gemini` or `gemini:<model>`  | Google Gemini, default `gemini-3.8-flash` (needs `GEMINI_API_KEY`)                           |
| `local`                       | Best already-downloaded model of `TM_LOCAL_MODELS` (large-v3-turbo, large-v3, medium, small) |
| `local:<model>`               | One Faster-Whisper model, downloaded if missing                                              |
| `placeholder`                 | No model: writes `[speech 3.2s]` for every speech window                                     |

The default chain ([ADR 033](../../docs/decisions/033-gemini-speech-engine.md)) is `gemini:gemini-3.8-flash,gemini:gemini-3.6-flash,cohere:cohere-transcribe-2.0,groq:whisper-large-v3,local`. Google counts rate limits per model, so 3.6 can take over when 3.8 is out of quota. An engine whose key is not set is skipped with a warning, so with only `GROQ_API_KEY` the chain is Groq, then local. See `src/tracemate_speech/config.py` for all variables.

### Cohere Transcribe (after Gemini)

[ADR 032](../../docs/decisions/032-cohere-speech-engine.md) adds Cohere. The default chain uses `cohere-transcribe-2.0` after the two Gemini models (28.7% WER with chunks on the Task 2.18 recording). To run Cohere's Arabic model first, with Groq as the fallback:

```sh
tm-speech transcribe <recording.flac> --out <runs>/cohere --language ar --engines cohere:cohere-transcribe-arabic-07-2026,groq:whisper-large-v3,local
```

The model returns text without timestamps, so the stage joins neighbouring speech regions into requests of at most 30 s and each line gets its chunk's times. Tiny or very quiet chunks are not sent, and noise output (`@@` markers, `<hesitation>`-style tags, emoji, one letter repeated) is removed. With `--language ar` everything is sent as Arabic, and the model handles English terms inside it. With `--language mixed` or `auto` (needs the `local` extra for the language detector), English stretches are sent as `en`. It takes no prompt, so `--vocabulary` has no effect on it. A trial key allows 20 requests a minute and 1,000 a month. Only use recordings of team members who know about it, or synthetic content, until the consent notice names Cohere ([ADR 030, D7](../../docs/decisions/030-processing-jobs.md#provider-consent-d7)).

### Gemini (first engine)

[ADR 033](../../docs/decisions/033-gemini-speech-engine.md) puts Google Gemini first in the default chain. A whole-file Gemini transcript scored 21.3% WER on the Task 2.18 recording; the in-app run with chunks is not scored yet. To score it on a labelled set:

```sh
tm-speech-eval transcribe <set> --engine gemini:gemini-3.8-flash --language ar
```

Like Cohere, it returns text without timestamps, so it gets chunks of at most 30 s and each line gets its chunk's times. The engine sends a fixed word-for-word instruction (Egyptian Arabic in Arabic script, English in Latin letters), not the stage prompt, so `--vocabulary` has no effect on it. A block of lines repeated back to back in one answer is kept once. A busy (500, 503, 504) or timed-out chunk is retried after 5, 15 and 30 s before the window falls back to the next engine. It can still invent words, so check its output against a reference. Free-tier requests may be used by Google and read by reviewers: never send real company recordings with a free-tier key, and only use recordings of team members who know about it until the consent notice names Google ([ADR 030, D7](../../docs/decisions/030-processing-jobs.md#provider-consent-d7)).

## Benchmark speech models (Task 2.17)

`tm-speech-eval transcribe` runs each engine on its own, with no fallback, over every recording of a labelled set. Every configuration goes through the same speech stage: the same VAD, windows and guards. The shortlist from Task 1.10, in Arabic mode:

```sh
tm-speech-eval transcribe <set>/manifest.json --runs <runs> --language ar --engine groq:whisper-large-v3 groq:whisper-large-v3-turbo local:large-v3-turbo local:small
tm-speech-eval score <set>/manifest.json --hypotheses <runs> --out <results> --confusions 20
```

Each configuration gets a folder named after the engine, language and vocabulary, for example `groq-whisper-large-v3@ar` or `groq-whisper-large-v3@mixed+vocab`. The folder holds the `.txt` and `.json` transcripts and a numbers-only `run.json` with the engine, settings, audio and processing seconds per recording and any failure. Finished recordings are skipped when the command runs again, so a Groq quota or a closed laptop costs only the recordings that are left. A rate limit shorter than `--max-wait` (default 300 s) is waited out. A longer one stops the configuration and marks the remaining recordings as not attempted. `--redo` transcribes everything again.

The score table then adds **Speed × real time**: audio seconds processed per second of work, so 30 means one hour of audio in two minutes. Speed depends on the computer and the network, so record both with the results.

Benchmark protocol:

1. Validate the set and record its size per language in the results.
2. Run every configuration on the same set, the same day if possible, with the same `--language`, vocabulary and VAD.
3. Score once without and once with any agreed equivalence list.
4. Report WER, CER, the Arabic-word and English-word WER, the unnormalized WER and speed, the dataset name, the package version from `run.json` and the computer used. Mark incomplete configurations.
5. Keep transcripts outside Git. Only the numbers-only result files may be shared.

## Evaluate speech-to-text output

Keep every labelled set **outside the repository**. Recordings and transcripts are sensitive (NFR-003). Write the references by hand by following [LABELLING.md](LABELLING.md).

1. Put the consented recordings in `<set>/audio/` and create the manifest and empty reference files:

   ```sh
   tm-speech-eval init <set>/audio --manifest <set>/manifest.json --name tm-speech-2026-12
   ```

2. In `manifest.json`, set each recording's `language` (`ar`, `en` or `mixed`), speaker count and consent note. Write each `references/<id>.txt`.
3. Check the set:

   ```sh
   tm-speech-eval validate <set>/manifest.json
   ```

4. Put each engine's output in `<runs>/<engine label>/<recording id>.txt`, for example `runs/groq-whisper-large-v3@ar/rec-001.txt`.
5. Score all engines:

   ```sh
   tm-speech-eval score <set>/manifest.json --hypotheses <runs> --out <results> --confusions 20
   ```

The table reports, per engine and per language group (`ar`, `en`, `mixed`, `all`):

| Column                    | Meaning                                                                                      |
| ------------------------- | -------------------------------------------------------------------------------------------- |
| WER %                     | (substitutions + deletions + insertions) / reference words after `tm-norm-1` normalization   |
| CER %                     | Character edit distance / reference characters, spaces removed                               |
| Arabic-word / English WER | Errors attributed to Arabic-script or Latin-script words (shows code-switching problems)     |
| Unnormalized WER %        | Whitespace split only, so the effect of the normalization rules stays visible                |
| incomplete                | The engine has missing hypotheses. Do not compare it with complete engines on the same table |

Rates are micro-averaged: total errors divided by total reference words across the recordings in a group. `--out` writes `summary.csv`, `recordings.csv`, `summary.md` and `run.json` (dataset, normalization version, aligner, tool version, missing files). These files contain numbers only and can be shared. `--confusions N` prints the most frequent word errors on screen only, because they contain transcript text.

`--equivalences file.tsv` applies a predeclared list of spellings a bilingual reviewer agrees are the same word, one `variant<TAB>canonical` per line, for example `ميتنج	meeting`. A single-word rule also matches with an attached Arabic article (`الميتنج` → `ال meeting`). Report scores with and without the list, and name the list in the results.

`examples/synthetic/` is a text-only example with invented sentences and two fake engines. It shows the format and is used by the tests. Run it with:

```sh
tm-speech-eval score examples/synthetic/manifest.json --hypotheses examples/synthetic/hypotheses
```

## Processing jobs

A worker that runs processing jobs claims them from the API's private worker API and never touches PostgreSQL, Redis or the audio volume. The route contract, lease rules and a Python example are in [docs/api/WORKER_API.md](../../docs/api/WORKER_API.md) ([ADR 030](../../docs/decisions/030-processing-jobs.md)). This package does not call it yet.
