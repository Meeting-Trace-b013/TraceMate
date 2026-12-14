# ADR 033 · Gemini as the first speech engine

**Status** Accepted on 2026-12-14 for the speech part of Task 3.1. Paula and Malak agreed on 2026-12-14 to the chain Gemini, then Cohere, then Groq, as reported by Ziad (Abdallah) in the project thread. Ziad then set the exact order below (a second Gemini model, Cohere Transcribe 2.0 instead of the Arabic model, Groq `whisper-large-v3` only); Paula and Malak have not confirmed that exact order yet. It adds an engine to the speech stage of [ADR 013](013-speech-stage.md), before the Cohere engine of [ADR 032](032-cohere-speech-engine.md). The extraction and summary models of Task 3.1 are not chosen here. [FR-027](../requirements/SRS.md#fr-027), [FR-013](../requirements/SRS.md#fr-013), [NFR-008](../requirements/SRS.md#nfr-008) and the provider consent rule ([ADR 030, D7](030-processing-jobs.md#provider-consent-d7)) apply.

## Decision

1. Add the engine spec `gemini:<model>`, by default `gemini:gemini-3.8-flash`. The model is part of the spec, so other models (for example `gemini-3.5-transcribe` or `gemini-transcribe-1`, both untested) need no code change. Older names such as `gemini-2.5-flash` returned 404 on the test key and are not hardcoded.
2. The worker calls `POST https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent` with the header `x-goog-api-key`. The body holds one user turn with a fixed instruction and the audio as `inline_data` (16 kHz mono FLAC, base64). It reads the text of the first candidate. The key comes from `GEMINI_API_KEY`. Without it, Gemini engines are skipped with a warning, like Groq and Cohere.
3. The default chain becomes `gemini:gemini-3.8-flash,gemini:gemini-3.6-flash,cohere:cohere-transcribe-2.0,groq:whisper-large-v3,local`. An engine whose key is missing is skipped with a warning, so a machine with only a Groq key keeps working.
4. `gemini-3.6-flash` is second because Google applies rate limits per project and lists them per model ([rate limits](https://ai.google.dev/gemini-api/docs/rate-limits)), so when 3.8 reaches its limit a 429 cools down only that model and 3.6 can take over. The docs do not say outright that the two models' counters are independent, and 3.6 has not been scored. If they share a counter, 3.6 fails fast with its own 429 and the window moves on to Cohere, so keeping it costs one request per cooldown. Check the per-model usage in Google AI Studio to confirm.
5. Cohere is `cohere-transcribe-2.0`, not the Arabic model, because it is the only Cohere model measured through the stage with chunks (28.7% WER). Groq `whisper-large-v3` is the Whisper with the best score (44.3% in `auto`, 40.0% with hints); `whisper-large-v3-turbo` and the local models are unscored, and `local` stays last only as an offline fallback.

## Why Gemini first

`gemini-3.8-flash` was sent the whole Task 2.18 recording (about 12 minutes of Egyptian Arabic mixed with English, 1,294 reference words) in one request outside the worker, with the instruction below. Its transcript was scored with `tm-speech-eval score` (`tm-norm-1`, no equivalence list) against the same script reference as the runs in [ADR 031](031-speech-language-approach.md#results). Rates are percentages.

| Engine, how it was called                                | WER  | CER  | Arabic-word WER | English-word WER |
| -------------------------------------------------------- | ---- | ---- | --------------- | ---------------- |
| Gemini `gemini-3.8-flash`, whole file                    | 21.3 | 13.7 | 28.3            | 10.6             |
| Cohere `cohere-transcribe-arabic-07-2026`, whole file    | 29.7 |      | 31.7            | 25.9             |
| ElevenLabs `scribe_v3`, whole file                       | 32.7 |      | 53.0            | 6.7              |
| Cohere `cohere-transcribe-2.0`, stage, 30 s chunks, `ar` | 28.7 | 22.0 | 32.5            | 20.7             |
| Groq `whisper-large-v3`, stage, `auto`                   | 44.3 | 32.3 | 63.1            | 19.8             |

Gemini had the lowest overall and Arabic-word error rates. Its unnormalized WER was 31.0%. Its most frequent errors were added filler words (ما, بس, يعني, ده) and a few dropped English terms. This is one recording of a read script, scored against the script text rather than a listened-to reference, so it is a first measurement, not verification.

## How the engine fits the stage

- **Instruction.** Gemini is a general model, so it needs an instruction: transcribe word for word, Egyptian Arabic mixed with English, Arabic in Arabic script and English in Latin letters, no translating, correcting or summarizing, one sentence per line, nothing when there is no speech. Windows labelled `en` get the same instruction with English named first. The instruction is fixed in `engines/gemini.py`.
- **No timestamps or speakers.** The answer is plain text. The engine declares `timestamps = False`, so the stage sends it chunks of neighbouring speech regions of at most 30 s (`TEXT_ONLY_CHUNK_S`) and each chunk becomes one line with its chunk's track times, exactly as for Cohere. Speakers are not needed from the engine: each track is one participant's own microphone, and the merge into one speaker-labelled transcript is Task 3.13.
- **No stage prompt or vocabulary.** The engine declares `prompts = False`, so the Whisper-style prompt and `--vocabulary` are not sent. Adding the vocabulary to the instruction is possible later, but it is not measured and could put words in people's mouths.
- **No temperature.** The stage asks for a higher temperature when it retries a repeated window. The engine does not send it and keeps the model default, because Google advises against lowering it for Gemini 3 models and it was not tested.
- **Noise and repetition.** Each answer line goes through `clean_text_only` (markers, tags, emoji, one letter repeated). If the newest lines repeat the block of lines right before them, the repeat is dropped, because the manual test repeated one block of lines. A blocked or empty answer, or thought parts from a thinking model, give no text. The stage's repetition and hallucination guards still run.
- **Size.** Google limits a request with inline audio to about 20 MB in total ([audio docs](https://ai.google.dev/gemini-api/docs/audio)). A 30-second FLAC chunk is about 1 MB, so chunking keeps every request far below it, and the Files API is not needed. The engine refuses a chunk over 14 MB of FLAC (base64 adds a third) so the window falls back to the next engine.
- **Errors.** A 429 waits for `Retry-After` or the `retryDelay` in the error body (15 s when neither is there) and retries twice before cooling down. A 401, 403, or a 400 about the API key cools down every Gemini engine. A 404 means the model is not available to that key. A busy model (500, 503 or 504) or a request timeout is retried for the same chunk after 5, 15 and 30 seconds, so one flaky request does not restart the whole window; after that it maps to `EngineUnavailable`. Size errors and other network errors map to `EngineUnavailable` at once. The key never appears in logs or errors.

## Known problems

- **Not verified.** In the manual test the model repeated one block of lines and invented one phrase that was not spoken. The repeat filter handles the first kind only. Invented text cannot be detected without a reference.
- **The in-app run is not scored.** The 21.3% came from one request for the whole file. The worker sends 30-second chunks, which gives the model less context; for Cohere a similar change raised WER from 29.7% to 38.7% at first. The first run through the worker (`tm-speech-eval transcribe --engine gemini:gemini-3.8-flash --language ar`) did not finish: Google answered 503 (model overloaded), then a request timed out, and a later run hit the free-tier rate limit with a wait of about 16 hours. Score that run before relying on the 21.3%.
- **Quota.** Free-tier limits per minute and per day apply and stopped the first in-app run. Daily limits reset at midnight Pacific time. The stage then falls back to Gemini 3.6, Cohere and Groq for the affected windows, so a meeting may be transcribed by more than one engine. A run of `gemini-3.7-flash` right after the 3.8 runs also hit a rate limit; it is not known whether that was a shared or its own limit. A paid key is needed for regular use.

## Privacy

Gemini is a third-party provider like Groq and Cohere. Under the [Gemini API terms](https://ai.google.dev/gemini-api/terms), content sent through unpaid (free-tier) services may be used by Google to improve its products and may be read by human reviewers. Paid services do not use it that way. So:

- Do not send real company or customer recordings with a free-tier key. Use team members who know about it and synthetic content.
- Under [ADR 030, D7](030-processing-jobs.md#provider-consent-d7), no real participant's audio goes to Gemini until the active consent notice names Google as a processor. The Task 3.11 notice update must name Google and Cohere.
- The key stays on the server ([FR-038](../requirements/SRS.md#fr-038)) and in `.env`, never in Git, logs or errors.

## Alternatives

- **Whole file in one request (Files API).** Closest to the manual test, but gives one timestamp for the whole recording, breaks [FR-013](../requirements/SRS.md#fr-013) line timing and the per-window fallback, and needs an upload step.
- **Asking Gemini for timestamps in the text.** Possible with a different instruction, but the times are generated text, not measured, and would need checking against the audio.
- **Cohere first (ADR 032 as proposed).** Second-best score, and the only engine scored with chunks inside the stage (Cohere 2.0, 28.7%), but higher error on English words. It stays as the fallback after the Gemini models.
- **ElevenLabs `scribe_v3`.** Word timestamps and the best English, but formal-Arabic rewriting of the dialect.

## Consequences

The speech worker gains `engines/gemini.py`, the `gemini:<model>` spec and `GEMINI_API_KEY`, and its default chain starts with Gemini 3.8 Flash, then Gemini 3.6 Flash, then Cohere Transcribe 2.0. The [FR-027](../requirements/SRS.md#fr-027) wording and the speech-to-text row of the [system architecture](../architecture/SYSTEM_ARCHITECTURE.md) name that order. Lines from Gemini and Cohere carry chunk times (at most 30 s) instead of segment times, which Task 3.13 must handle when it merges tracks. The consent notice (Task 3.11) must name Google and Cohere before real meetings.
