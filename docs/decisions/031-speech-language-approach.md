# ADR 031 · Speech language approach for mixed Arabic and English meetings

**Status** Accepted on 2026-12-14 with the speech chain of [ADR 033](033-gemini-speech-engine.md): Paula and Malak agreed, as reported by Ziad (Abdallah) in the project thread. Proposed for Task 2.18 on 2026-12-13. The measurement below is a first run on one recording, not verification. [FR-018](../requirements/SRS.md#fr-018), [FR-027](../requirements/SRS.md#fr-027) and the measurement portion of [NFR-006](../requirements/SRS.md#nfr-006) apply. It builds on the speech stage of [ADR 013](013-speech-stage.md) and the benchmark runner of Task 2.17.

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

## Alternatives

- **Arabic only (`ar`).** Lowest effort and the FR-018 default, but English terms were transcribed badly or dropped (English-word WER 79.1).
- **Mixed (`mixed`).** Similar accuracy to auto, but the local detector made it slower than real time on CPU.
- **Auto without hints.** Simpler setup, about 4 WER points worse than auto with hints on this recording.

## Limits

One recording, a read script rather than a natural meeting, one room microphone, no speaker separation and a reference that was not checked by listening. The numbers show a direction, not an acceptance result. Repeat the comparison on the consented labelled set with per-participant tracks before marking FR-018 or NFR-006 Verified.

## Consequences

Projects with mixed meetings should be set to auto with a vocabulary list. Task 3.1 uses the second table as a starting point for the model choice. Task 4.9 may revisit the detector thresholds, which would change the mixed and auto results.
