# ADR 033 · Gemini as an optional speech engine

**Status** Proposed for Task 3.1 on 2026-12-14. Team approval is not recorded. It adds an optional engine to the speech stage of [ADR 013](013-speech-stage.md), next to the Cohere engine of [ADR 032](032-cohere-speech-engine.md). It does not choose the default engine: that stays with Task 3.1 after measurement. [FR-027](../requirements/SRS.md#fr-027), [FR-013](../requirements/SRS.md#fr-013), [NFR-008](../requirements/SRS.md#nfr-008) and the provider consent rule ([ADR 030, D7](030-processing-jobs.md#provider-consent-d7)) apply.

## Decision

1. Add the engine spec `gemini:<model>`, by default `gemini:gemini-3.8-flash`. The model is part of the spec, so other models (for example `gemini-3.5-transcribe` or `gemini-transcribe-1`, both untested) need no code change. Older names such as `gemini-2.5-flash` returned 404 on the test key and are not hardcoded.
2. The worker calls `POST https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent` with the header `x-goog-api-key`. The body holds one user turn with a fixed instruction and the audio as `inline_data` (16 kHz mono FLAC, base64). It reads the text of the first candidate. The key comes from `GEMINI_API_KEY`. Without it, Gemini engines are skipped with a warning, like Groq and Cohere.
3. The engine is opt-in. The built-in default chain stays Groq first, and Gemini is not in it.

## Why add it

In a manual test outside the worker, `gemini-3.8-flash` was sent the whole Task 2.18 recording (about 10 minutes of Egyptian Arabic mixed with English) in one request, and the text read well. It has not been scored against the script reference, so there is no WER to compare with Cohere (29.7%), ElevenLabs (32.7%) or Groq auto (44.3%) in [ADR 031](031-speech-language-approach.md#results). The engine exists so it can be scored through the same stage with `tm-speech-eval transcribe`.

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
- **Whole file versus chunks.** The manual test sent the whole file. The worker sends 30-second chunks, which gives the model less context. For Cohere the same change raised WER from 29.7% to 38.7% at first. Score Gemini through the worker before comparing it: `tm-speech-eval transcribe --engine gemini:gemini-3.8-flash --language ar`, then `auto`.
- **Quota.** Free-tier limits per minute and per day apply and may stop a long meeting part way. The stage then falls back to the next engine for those windows.

## Privacy

Gemini is a third-party provider like Groq and Cohere. Under the [Gemini API terms](https://ai.google.dev/gemini-api/terms), content sent through unpaid (free-tier) services may be used by Google to improve its products and may be read by human reviewers. Paid services do not use it that way. So:

- Do not send real company or customer recordings with a free-tier key. Use team members who know about it and synthetic content.
- Under [ADR 030, D7](030-processing-jobs.md#provider-consent-d7), no real participant's audio goes to Gemini until the active consent notice names Google as a processor. The Task 3.11 notice update must name it if the team keeps this engine.
- The key stays on the server ([FR-038](../requirements/SRS.md#fr-038)) and in `.env`, never in Git, logs or errors.

## Alternatives

- **Whole file in one request (Files API).** Closest to the manual test, but gives one timestamp for the whole recording, breaks [FR-013](../requirements/SRS.md#fr-013) line timing and the per-window fallback, and needs an upload step.
- **Asking Gemini for timestamps in the text.** Possible with a different instruction, but the times are generated text, not measured, and would need checking against the audio.
- **Not adding it.** Leaves Gemini unmeasured, so Task 3.1 could not compare it fairly.

## Consequences

The speech worker gains `engines/gemini.py`, the `gemini:<model>` spec and `GEMINI_API_KEY`. Nothing changes for users of the default chain. If the team later chooses Gemini in Task 3.1, a new or updated record changes the default chain, the [FR-027](../requirements/SRS.md#fr-027) wording and the consent notice.
