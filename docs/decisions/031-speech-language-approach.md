# ADR 031 · Speech language approach for mixed Arabic and English meetings

**Status** Proposed for Task 2.18 on 2026-12-13. Team approval was not recorded until the maintainer accepted it on 2026-12-23 (below). The measurement below is a first run on one recording, not verification. [FR-018](../requirements/SRS.md#fr-018), [FR-027](../requirements/SRS.md#fr-027) and the measurement portion of [NFR-006](../requirements/SRS.md#nfr-006) apply. It builds on the speech stage of [ADR 013](013-speech-stage.md) and the benchmark runner of Task 2.17.

**Accepted as implemented on 2026-12-23 by the maintainer (DOC-15).** The behavior the code implements, including choices recorded below as proposed or needing team approval, is accepted. Anything below that the code does not implement is postponed beyond graduation with the [open decisions](README.md#open-decisions-and-implementation-follow-up).

## Decision

For meetings that switch between Arabic and English, run the speech stage with `--language auto` and a project vocabulary list (`--vocabulary`). Do not use Arabic-only mode for such meetings, because English words are lost. Mixed mode scored about the same as auto but took longer than real time on a CPU laptop, because its local language detector runs on every speech region.

The FR-018 default of Arabic in the specification, the detector thresholds in `language.py` (Task 4.9) and the engine chain of [ADR 013](013-speech-stage.md) are unchanged. Choosing a speech model, including engines outside the stage, belongs to Task 3.1 and needs its own ADR.

## Test setup

- One recording of lines 1 to 87 of a fictional three-person meeting script, read aloud in Egyptian Arabic with English terms. About 12 minutes and 1,294 reference words.
- One room microphone, saved as a WhatsApp MP3. No speaker separation.
- The reference is the script text. It was not checked by listening, so lines read differently from the script count as errors.
- Scored with `tm-speech-eval score` (`tm-norm-1`). Hidden Unicode direction marks were stripped from every hypothesis before the final scoring.
- Vocabulary hints: Rehla, seat selection, OTP, backend, endpoint, pagination, staging server, payment, notifications.
- The recording, reference and transcripts stay outside Git. Only the numbers below are recorded.

## Results

Speech stage, Groq `whisper-large-v3` only (no fallback). Rates are percentages.

| Configuration     | WER  | CER  | Arabic-word WER | English-word WER | Unnormalized WER |
| ----------------- | ---- | ---- | --------------- | ---------------- | ---------------- |
| `ar`              | 76.3 | 64.1 | 74.5            | 79.1             | 81.8             |
| `auto`            | 44.3 | 32.3 | 63.1            | 19.8             | 51.6             |
| `mixed`           | 45.3 | 32.6 | 63.1            | 22.1             | 53.5             |
| `auto` with hints | 40.0 | 29.3 | 56.0            | 19.2             | 52.8             |

The `mixed` run took about 13 minutes of processing for 12.2 minutes of audio on a CPU laptop. Groq `whisper-large-v3-turbo` and the local models were not run.

As input for Task 3.1 only, two other providers were called directly on the whole file, without the stage's VAD, windows or guards. These scores do not compare like for like with the table above.

| Configuration                                                     | WER  | CER  | Arabic-word WER | English-word WER | Unnormalized WER |
| ----------------------------------------------------------------- | ---- | ---- | --------------- | ---------------- | ---------------- |
| Cohere `cohere-transcribe-arabic-07-2026`                         | 29.7 | 22.6 | 31.7            | 25.9             | 48.9             |
| ElevenLabs `scribe_v3`                                            | 32.7 | 21.9 | 53.0            | 6.7              | 43.1             |
| Hybrid: ElevenLabs for English spans of 4+ words, Cohere for rest | 28.9 | 22.9 | 33.1            | 22.3             | 45.0             |

ElevenLabs rewrote Egyptian dialect into formal Arabic, which explains its high Arabic-word WER despite its low English-word WER.

## Task 2.17 repeat

On 2026-12-15 the comparison was repeated through the stage on a second recording: one team member reading scenes 1 to 3 of the fictional NOVA STREET script into a headset microphone (510 reference words, the script text as reference). Groq ran with a 16-term vocabulary list. The language detector was not installed, so in `auto` mode the engine detected the language. Rates are percentages.

| Configuration                           | WER  | CER  | Arabic-word WER | English-word WER | Speed × real time |
| --------------------------------------- | ---- | ---- | --------------- | ---------------- | ----------------- |
| Groq `whisper-large-v3`, `ar`           | 76.5 | 64.6 | 72.3            | 81.6             | 28.2              |
| Groq `whisper-large-v3-turbo`, `ar`     | 68.0 | 61.4 | 56.4            | 82.5             | 33.4              |
| Groq `whisper-large-v3`, `auto`         | 52.2 | 42.6 | 50.7            | 53.9             | 1.3               |
| Groq `whisper-large-v3-turbo`, `auto`   | 49.6 | 40.7 | 41.5            | 59.6             | 1.6               |
| Groq `whisper-large-v3`, `auto` + hints | 35.9 | 28.6 | 30.1            | 43.0             | 1.6               |
| Groq turbo, `auto` + hints              | 41.0 | 32.3 | 31.9            | 52.2             | 1.7               |

The direction matches the first run: Arabic-only mode drops most English words and whole sentences, and auto with hints is the best Whisper setup. Auto mode ran far slower than Arabic mode on this laptop. In the same session Cohere `cohere-transcribe-2.0` in `ar` mode scored 7.8% on this recording, and it is the first engine of the default chain ([ADR 032](032-cohere-speech-engine.md#task-217-benchmark)). These scores used a reference that wrote the first line's spoken numbers as words, which was later changed to digits.

## Alternatives

- **Arabic only (`ar`).** Lowest effort and the FR-018 default, but English terms were transcribed badly or dropped (English-word WER 79.1).
- **Mixed (`mixed`).** Similar accuracy to auto, but the local detector made it slower than real time on CPU.
- **Auto without hints.** Simpler setup, about 4 WER points worse than auto with hints on this recording.

## Limits

One recording, a read script rather than a natural meeting, one room microphone, no speaker separation and a reference that was not checked by listening. The numbers show a direction, not an acceptance result. Repeat the comparison on the consented labelled set with per-participant tracks before marking FR-018 or NFR-006 Verified.

## Consequences

Projects with mixed meetings should be set to auto with a vocabulary list, which also helps when the chain falls back from Cohere to Groq. Task 3.1 used the second table as a starting point for the model choice, and [ADR 032](032-cohere-speech-engine.md) records the result. Task 4.9 may revisit the detector thresholds, which would change the mixed and auto results.
