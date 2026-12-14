# ADR 032 · Cohere Transcribe as the first speech engine

**Status** Accepted on 2026-12-14. Paula and Malak agreed on 2026-12-14 to the chain Gemini, then Cohere, then Groq, as reported by Ziad (Abdallah) in the project thread. Ziad then set the exact order below (a second Gemini model, Cohere Transcribe 2.0 instead of the Arabic model, Groq `whisper-large-v3` only); Paula and Malak have not confirmed that exact order yet. Proposed for Task 3.1 on 2026-12-13. The chain puts Gemini ([ADR 033](033-gemini-speech-engine.md)) before Cohere, so Cohere is not the first engine. It adds an engine to the speech stage of [ADR 013](013-speech-stage.md) and uses the measurement in [ADR 031](031-speech-language-approach.md). [FR-027](../requirements/SRS.md#fr-027), [FR-013](../requirements/SRS.md#fr-013), [NFR-008](../requirements/SRS.md#nfr-008) and the provider consent rule ([ADR 030, D7](030-processing-jobs.md#provider-consent-d7)) apply.

## Decision

1. Add the engine spec `cohere:<model>`, by default `cohere:cohere-transcribe-arabic-07-2026`. The worker calls `POST https://api.cohere.com/v2/audio/transcriptions` with the fields `model`, `language` and `file` (16 kHz mono FLAC) and reads the `text` field of the answer. The key comes from `COHERE_API_KEY`. Without it, Cohere engines are skipped with a warning, like Groq engines without `GROQ_API_KEY`.
2. The default chain is `gemini:gemini-3.8-flash,gemini:gemini-3.6-flash,cohere:cohere-transcribe-2.0,groq:whisper-large-v3,local` ([ADR 033](033-gemini-speech-engine.md)). The chain uses `cohere-transcribe-2.0`, which scored 28.7% WER (CER 22.0%, Arabic-word 32.5%, English-word 20.7%) through the stage with 30 s chunks and `--language ar` on the Task 2.18 recording. The Arabic model stays the engine's default for `cohere` without a model name; its chunked accuracy is not measured. This record originally proposed Cohere first, run with `--language ar`.
3. Do not build a hybrid of Cohere and ElevenLabs. ElevenLabs `scribe_v3` can be added later as another engine.

## Why Cohere

On one read recording, called on the whole file outside the stage, Cohere had the lowest word error rate (29.7%) and the lowest Arabic-word error rate (31.7%) of the models tried. ElevenLabs had 32.7% overall and was best on English words (6.7%), but rewrote Egyptian dialect as formal Arabic (53.0% on Arabic words). Groq `whisper-large-v3` in auto mode with hints had 40.0%. A hybrid of Cohere and ElevenLabs reached 28.9%, which does not justify running two providers per window. Full tables are in [ADR 031](031-speech-language-approach.md#results).

## How the engine fits the stage

[Cohere's documentation](https://docs.cohere.com/docs/transcribe) states, for the Arabic model:

- **No timestamps.** The answer is text only. One request per five-minute window would give one transcript line for up to five minutes, which breaks line timing for [FR-013](../requirements/SRS.md#fr-013) and the track merge of Task 3.13. The engine therefore declares `timestamps = False`. For such an engine the stage joins neighbouring speech regions of the window into chunks of at most 30 seconds of window audio (`TEXT_ONLY_CHUNK_S`) and sends one request per chunk. Each chunk becomes one line from the start of its first region to the end of its last on the track. Chunks with less than 0.5 s of speech or an RMS level below 0.002 (about -54 dBFS) are not sent. Windows, checkpoints and fallback stay per window: if any chunk request fails, the whole window moves to the next engine.
- **Language is required.** Every request carries the language of its window: `ar` or `en`, and `ar` when the window has none. With `--language ar` every chunk is sent as Arabic, and the model handles English terms inside Arabic. With `--language mixed` or `auto`, the local detector labels each speech region and the stage already splits windows where the label changes, so a chunk never mixes languages and English chunks are sent as `en`. The detector needs the `local` extra (Faster-Whisper). Without it the stage warns and every chunk is sent as Arabic. Which mode scores better with Cohere is not measured.
- **No prompt or vocabulary.** The engine declares `prompts = False`, so the stage sends no style prompt and the vocabulary has no effect. The hallucination and repetition guards still run. The low-confidence silence guard has no data, because Cohere returns no confidence. Instead the engine removes noise output by its shape (`clean_text_only` in `guards.py`): tokens containing `@@` markers, tags in angle brackets such as `<hesitation>`, tokens with no letters or digits (emoji, music notes, symbols), and words of four or more letters that are mostly one unit of up to three letters repeated (`ياااا`, `ويويوي`). Numbers are kept.
- **Size.** 25 MB per request. A 30-second FLAC chunk is about 1 MB.
- **Rate limits.** Trial keys allow 20 requests a minute and 1,000 a month ([rate limits](https://docs.cohere.com/docs/rate-limits)) and are for evaluation. A 429 without `Retry-After` waits 15 seconds and retries twice before the engine cools down and the window falls back to Groq. A 401, 403 or 498 cools down every Cohere engine. Chunked requests use about 2 to 3 requests per minute of speech per participant, plus occasional repetition retries.

## Alternatives

- **One request per five-minute window.** Fewer requests and more context per request, but only one timestamp per window.
- **Cohere text aligned to Whisper word times.** Keeps longer context, but needs a second engine call for every window and an alignment step.
- **One request per speech region.** The first version of this engine. On the Task 2.18 recording it scored 38.7% WER (Arabic words 35.6%, English words 41.9%), against 29.7% for the whole file, and produced noise lines on short or quiet regions, because the model had little context.
- **`cohere-transcribe-2.0`.** Returns word timestamps but is not the Arabic fine-tune and was not measured. It works with this engine through `cohere:cohere-transcribe-2.0`, still sent in chunks.
- **ElevenLabs `scribe_v3` first.** Word timestamps and the best English, but formal-Arabic rewriting of the dialect.

## Limits

The 29.7% came from one request for the whole file, and one request per region gave 38.7%. Accuracy with 30-second chunks and the noise filter is not measured yet. Rerun the Task 2.18 recording with `tm-speech-eval transcribe --engine cohere:cohere-transcribe-arabic-07-2026 --language ar` and then the consented labelled set (Task 3.12) before approving this record. The trial key cannot carry production use. A paid key or a dedicated deployment is needed beyond the graduation demo.

## Privacy

Cohere is a third-party provider like Groq. Under [ADR 030, D7](030-processing-jobs.md#provider-consent-d7), no real participant's audio goes to it until the active consent notice names that processing. Until then use team members who know about it and synthetic content. The Task 3.11 notice update must name Cohere. The key stays on the server ([FR-038](../requirements/SRS.md#fr-038)) and never appears in logs or errors.

## Consequences

With [ADR 033](033-gemini-speech-engine.md), the default chain in `config.py` is Gemini 3.8 Flash, Gemini 3.6 Flash, Cohere Transcribe 2.0, Groq `whisper-large-v3`, then local Whisper, and the [FR-027](../requirements/SRS.md#fr-027) wording and the speech-to-text row of the [system architecture](../architecture/SYSTEM_ARCHITECTURE.md) name that order. Cohere 2.0 scored 28.7% WER with chunks; the Arabic model's chunked accuracy is not measured. Task 3.1 also covers the extraction models, which this record does not choose.
