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

1. Copy `.env.example` to `.env` in this folder and put your Groq key in it. `.env` is ignored by Git. Never paste keys into issues, pull requests or chat.
2. Transcribe recordings:

   ```sh
   tm-speech transcribe <recording.flac> [more files] --out <runs>/<label> --language ar --vocabulary "TraceMate, backend, Groq"
   ```

   `--language` is the project speech language: `ar` (default), `en`, `mixed` or `auto`. `--engines` overrides the chain, for example `--engines groq:whisper-large-v3` to benchmark one engine without fallbacks, or `--engines local:small`. `--engines placeholder` runs the whole stage without any model.

Each recording produces `<name>.txt`, which `tm-speech-eval score` reads, and `<name>.json` with every line's track time, language, confidence and engine. The tool prints counts only. Keep the output folder outside Git because it contains transcript text.

| Engine spec                   | Meaning                                                                                      |
| ----------------------------- | -------------------------------------------------------------------------------------------- |
| `groq:whisper-large-v3`       | Groq cloud Whisper (needs `GROQ_API_KEY`). Skipped with a warning when the key is not set    |
| `groq:whisper-large-v3-turbo` | Faster Groq model with its own rate limits                                                   |
| `local`                       | Best already-downloaded model of `TM_LOCAL_MODELS` (large-v3-turbo, large-v3, medium, small) |
| `local:<model>`               | One Faster-Whisper model, downloaded if missing                                              |
| `placeholder`                 | No model: writes `[speech 3.2s]` for every speech window                                     |

The default chain is `groq:whisper-large-v3,groq:whisper-large-v3-turbo,local`. See `src/tracemate_speech/config.py` for all variables.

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
