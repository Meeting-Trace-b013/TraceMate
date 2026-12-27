# Speech worker

Python package `tracemate_speech`:

- **Speech stage** (Task 2.19): silence removal with Silero VAD and transcription behind a swappable engine interface, with the Cohere, Groq and Faster-Whisper fallback chain and quality guards. [ADR 013](../../docs/decisions/013-speech-stage.md)
- **Processing jobs** (Task 3.11): `tm-speech work` claims jobs from the private worker API and runs them through the six stages. [ADR 036](../../docs/decisions/036-worker-job-loop.md)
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

Without `local`, only the cloud engines (Cohere and Groq) work, and the commands stop with an error until you choose the less accurate energy detector with `--vad energy` or `TM_VAD=energy` ([why](../../docs/decisions/013-speech-stage.md#speech-detector-vad-01-and-vad-03-2026-12-27)).

## Run the speech stage

1. Copy `.env.example` to `.env` in this folder and put your Cohere key (`COHERE_API_KEY`) and Groq key (`GROQ_API_KEY`) in it. `.env` is ignored by Git. Never paste keys into issues, pull requests or chat.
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
| `cohere` or `cohere:<model>`  | Cohere Transcribe, default `cohere-transcribe-2.0` (needs `COHERE_API_KEY`)                  |
| `local`                       | Best already-downloaded model of `TM_LOCAL_MODELS` (large-v3-turbo, large-v3, medium, small) |
| `local:<model>`               | One Faster-Whisper model, downloaded if missing                                              |
| `placeholder`                 | No model: writes `[speech 3.2s]` for every speech window                                     |

The default chain is `cohere:cohere-transcribe-2.0,groq:whisper-large-v3-turbo,groq:whisper-large-v3,local` ([ADR 032](../../docs/decisions/032-cohere-speech-engine.md)). An engine whose key is not set is skipped with a warning, so a machine with only a Groq key starts with Groq. See `src/tracemate_speech/config.py` for all variables.

### Cohere Transcribe (first engine)

[ADR 032](../../docs/decisions/032-cohere-speech-engine.md) puts Cohere's general model `cohere-transcribe-2.0` first, with Groq as the fallback. It had the lowest error rate in the Task 2.17 benchmark. The Arabic model `cohere-transcribe-arabic-07-2026` wrote English words in Arabic letters and scored worse. To run Cohere alone:

```sh
tm-speech transcribe <recording.flac> --out <runs>/cohere --language ar --engines cohere:cohere-transcribe-2.0
```

The stage joins neighbouring speech regions into requests of at most 30 s. The engine asks Transcribe 2 models for word times, and the stage uses them to place each line and to split it at a silence or a gap between words longer than 1 s. The older models have no word times, so their requests never cross such a silence ([why](../../docs/decisions/032-cohere-speech-engine.md#lines-and-long-silences-fr-013-2026-12-24)). Tiny or very quiet chunks are not sent, and noise output (`@@` markers, `<hesitation>`-style tags, emoji, one letter repeated) is removed. With `--language ar` everything is sent as Arabic, and the model handles English terms inside it. With `--language mixed` or `auto` (needs the `local` extra for the language detector), English stretches are sent as `en`. It takes no prompt, so `--vocabulary` has no effect on it. A dropped connection or a Cohere server error resends the same chunk after 5 and 15 seconds before the chain moves on. A trial key allows 20 requests a minute and 1,000 a month. Only use recordings of team members who know about it, or synthetic content, until the consent notice names Cohere ([ADR 030, D7](../../docs/decisions/030-processing-jobs.md#provider-consent-d7)).

## Merge a meeting's tracks (Tasks 3.13 and 3.14)

Each laptop records only its own participant, so a meeting has one track per session. After each track is transcribed, `tm-speech timeline` puts every line on one timeline in server time and numbers it:

```sh
tm-speech timeline <job>/manifest.json --tracks <job>/tracks --out <job>/timeline.json --transcript <job>/lines.json
```

- `manifest.json` is the job manifest in the [worker API](../../docs/api/WORKER_API.md#manifest) format: sessions with `participantId`, `startedAt`, `clockUncertaintyMs` and `clockSamples`, and the chunks.
- `tracks/` holds one `<sessionId>.json` per session, written by `tm-speech transcribe` for that session's chunks joined in sequence order. A session without a file stops the command, unless `--allow-missing` is given (no speech, or a withdrawn participant).

**Timing ([ADR 010](../../docs/decisions/010-clock-alignment.md)).** A line's track time goes through the chunk map back to the media offset, so a pause keeps its length. The offset becomes server time by interpolating between the session's clock samples, with the larger bound of the two. Outside the samples the nearest one is used and the bound grows by 100 ppm of the distance. Without samples the session start is used. Every line keeps its session and participant, which names the microphone, not the voice ([ADR 009](../../docs/decisions/009-speaker-overlap.md)).

**Joining.** Neighbouring lines of one participant become one line when nobody else spoke in between and the silence is at most 5 s, up to 30 s per line and never across a break in the recording ([ADR 032](../../docs/decisions/032-cohere-speech-engine.md#gaps-between-words-fr-013-2026-12-27)).

**Guards.** Nothing is deleted. A line left out of extraction keeps its flag and `duplicateOf` in the timeline for review.

| Flag               | When                                                                                                                                                                                                                                                          | Extraction |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `echo`             | Another laptop heard the same voice: the times overlap within both clock bounds plus 0.3 s, at least 70% of the quieter line's words appear in order in the louder line, the quieter line has at least 3 words and its level is at most 0.6 of the louder one | Left out   |
| `possible_echo`    | The same words at the same time, but not clearly quieter. Wording and timing alone are not enough evidence                                                                                                                                                    | Kept       |
| `repeat`           | The same participant's line repeated within 10 s (an engine loop across windows)                                                                                                                                                                              | Left out   |
| `implausible_rate` | More than 6 words a second in a line of 8 words or more, often invented text                                                                                                                                                                                  | Kept       |
| `overlap`          | Two participants speaking at once. Both lines stay (genuine overlap is preserved)                                                                                                                                                                             | Kept       |

`timeline.json` holds every line with its number, participant, session, times from the timeline start, server time, bound, text, engine and flags. `lines.json` holds `{line, speaker, text}` for the kept lines, the input of the [extraction worker](../extraction-worker/README.md). Line numbers are those of the timeline, so evidence points at the full timeline. The speaker is the participant ID, which the API maps to a name. The thresholds come from the prototype and have not been measured on two laptops in one room (Task 3.18). The command prints counts only. Both files contain transcript text, so keep them outside Git.

## Benchmark speech models (Task 2.17)

`tm-speech-eval transcribe` runs each engine on its own, with no fallback, over every recording of a labelled set. Every configuration goes through the same speech stage: the same VAD, windows and guards. The shortlist from Task 1.10, in Arabic mode, then the Cohere models of Task 3.1:

```sh
tm-speech-eval transcribe <set>/manifest.json --runs <runs> --language ar --engine groq:whisper-large-v3 groq:whisper-large-v3-turbo local:large-v3-turbo local:small
tm-speech-eval transcribe <set>/manifest.json --runs <runs> --language ar --engine cohere:cohere-transcribe-2.0 cohere:cohere-transcribe-arabic-07-2026
tm-speech-eval score <set>/manifest.json --hypotheses <runs> --out <results> --confusions 20
```

Each configuration gets a folder named after the engine, language and vocabulary, for example `groq-whisper-large-v3@ar` or `groq-whisper-large-v3@mixed+vocab`. The folder holds the `.txt` and `.json` transcripts and a numbers-only `run.json` with the engine, settings, audio and processing seconds per recording and any failure. Finished recordings are skipped when the command runs again, so a Groq quota or a closed laptop costs only the recordings that are left. A rate limit shorter than `--max-wait` (default 300 s) is waited out. A longer one stops the configuration and marks the remaining recordings as not attempted. `--redo` transcribes everything again.

The score table then adds **Speed × real time**: audio seconds processed per second of work, so 30 means one hour of audio in two minutes. Speed depends on the computer and the network, so record both with the results.

Whisper engines lose English words in Arabic mode, so also run them with `--language auto --vocabulary "..."` ([ADR 031](../../docs/decisions/031-speech-language-approach.md)). The first results with Cohere are in [ADR 032](../../docs/decisions/032-cohere-speech-engine.md#task-217-benchmark).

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

## Run processing jobs (Task 3.11)

`tm-speech work` claims processing jobs from the API's private worker API and runs them through the six stages ([ADR 036](../../docs/decisions/036-worker-job-loop.md)). It never touches PostgreSQL, Redis or the audio volume. The contract is [docs/api/WORKER_API.md](../../docs/api/WORKER_API.md) ([ADR 030](../../docs/decisions/030-processing-jobs.md)).

```sh
tm-speech work --once --engines placeholder --vad energy   # one job, no model
tm-speech work --allow-providers                           # keep claiming, Groq chain
```

| Stage           | What happens                                                                                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `preparing`     | Every chunk is downloaded through the checked audio route into the private scratch directory and checked against the manifest.                                     |
| `transcribing`  | Each session's chunks are joined in order and transcribed with the engine chain.                                                                                   |
| `synchronizing` | The tracks become one timeline with the guards. `tm-extract respell` corrects its English words, then the lines are published and completing the stage seals them. |
| `extracting`    | `tm-extract stage` runs with the same claim, so the [extraction worker](../extraction-worker/README.md) must be installed.                                         |
| `summarizing`   | `tm-extract summarize` runs with the same claim and publishes the summary.                                                                                         |
| `validating`    | Completes.                                                                                                                                                         |

Settings come from the environment or this folder's `.env` (see `.env.example`). `WORKER_API_TOKEN` is required and is the API's token. `WORKER_API_URL` defaults to `http://127.0.0.1:3001`. `TM_WORKER_SCRATCH` and `TM_EXTRACT_COMMAND` are optional, and every one has a flag. The chain is `TM_SPEECH_ENGINES` or the default Groq chain.

**Speech language and vocabulary.** Each job uses its project's settings from the app (**Settings** in the project, [FR-018](../../docs/requirements/SRS.md#fr-018)), as they are when the job is claimed. `--language` and `--vocabulary` replace them for every job of this worker, for tests. `TM_SPEECH_LANGUAGE` (default `ar`) and `TM_SPEECH_VOCABULARY` apply only when the API sends no settings. Cohere takes no vocabulary, so in transcription the words reach only the Whisper engines.

**English words.** Cohere writes many English words of Arabic speech in Arabic letters (`المينيو سكرين`). Before the lines are published, `tm-extract respell` puts them in English letters (`الـ menu screen`), with the project's vocabulary as a guide ([ADR 044](../../docs/decisions/044-english-words.md)). Only the text of a line can change. When no model answers or the command fails, the transcript is published as the engine wrote it, with a warning.

**Provider consent.** Until the consent notice names third-party providers ([ADR 030, D7](../../docs/decisions/030-processing-jobs.md#provider-consent-d7)), a chain with Groq or Cohere needs `--allow-providers` (or `TM_ALLOW_PROVIDERS=1`). Use it only for recordings of team members who know about it, or synthetic content.

The command prints one line per job with counts, never transcript text or the token. A lost lease stops the job quietly. Any other problem fails it with a public code: `speech_unavailable`, `audio_unavailable`, `timeline_invalid`, `extraction_failed`, `summary_failed` or `worker_error`. When no model answers, `tm-extract` fails the job itself with `extraction_unavailable` or `summary_unavailable`, and the line shows that code. Ctrl+C stops the worker, and a job it held returns to the queue when its lease ends.

### Automatic worker on the development stack

`npm run deploy:quick -- up` also starts a `worker` container that runs `tm-speech work` for the stack, so a meeting finalized in the app is claimed without a manual command. Put the keys and `TM_ALLOW_PROVIDERS=1` in this folder's `.env` to use the Groq, Cohere and Gemini chain. Without `TM_ALLOW_PROVIDERS=1` the chain is refused. The container reads the checkout's `services/` folder, so after changing worker code run `docker restart tracemate-quick-dev-worker-1`. It is a development service only: the production worker service remains a later task.

### Against the Docker development stack

Port 3001 is never published, so a worker reaches a Docker API from a container on the same network. On Windows a native API cannot store audio (its private-directory check), so use the stack. From the repository root in PowerShell:

```powershell
Remove-Item Env:WORKER_API_TOKEN -ErrorAction SilentlyContinue   # Compose prefers a shell variable over the env file
npm run deploy:quick -- up
$seed = node scripts/dev/seed-meeting.mjs --api http://127.0.0.1:3227 | ConvertFrom-Json
Invoke-RestMethod -Method Post "http://127.0.0.1:3227/api/v1/meetings/$($seed.meetingId)/processing-jobs" -ContentType "application/json" -Body "{}" -Headers @{ Authorization = "Bearer $($seed.leaderToken)"; "Idempotency-Key" = [guid]::NewGuid() }
$tok = (Select-String -Path infra\.env.quick -Pattern '^WORKER_API_TOKEN=(.+)$').Matches[0].Groups[1].Value
docker run --rm --network tracemate-quick-dev_default -e WORKER_API_TOKEN=$tok -e WORKER_API_URL=http://quick-api:3001 -v "${PWD}:/repo:ro" python:3.12-slim sh -c "cp -r /repo/services /tmp/s && pip install -q /tmp/s/speech-worker /tmp/s/extraction-worker && tm-speech --env-file /none work --once --engines placeholder --vad energy"
```

The seed meeting holds synthetic tones, so it proves the job path, not transcription quality. Add `-e GROQ_API_KEY=...` and replace the engine flags with `--allow-providers` to run the Groq chain.
