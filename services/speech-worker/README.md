# Speech worker

Python package `tracemate_speech`. It will hold the speech-to-text worker stages (silence removal and transcription behind a swappable interface, Task 2.19). It currently provides the speech evaluation toolkit from Task 2.16: the labelled-set format, the predeclared normalization rules and the WER/CER scoring tool used to benchmark speech models (Tasks 2.17 and 2.18).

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

`rapidfuzz` is optional at run time (`pip install -e ".[fast]"`). It makes alignment of long recordings fast. Without it a pure-Python aligner gives the same edit distances. CI runs the tests both with and without it.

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
