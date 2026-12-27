# ADR 032 · Cohere Transcribe as the first speech engine

**Status** Proposed for Task 3.1 on 2026-12-13. Accepted on 2026-12-15 with `cohere-transcribe-2.0` as the first engine of the default chain, after the [Task 2.17 benchmark](#task-217-benchmark); the approval is recorded in the Task 2.17 pull request. The maintainer approved the resulting deviation from the Features engine order on 2026-12-23 (DOC-16). It adds an engine to the speech stage of [ADR 013](013-speech-stage.md) and uses the measurement in [ADR 031](031-speech-language-approach.md). [FR-027](../requirements/SRS.md#fr-027), [FR-013](../requirements/SRS.md#fr-013), [NFR-008](../requirements/SRS.md#nfr-008) and the provider consent rule ([ADR 030, D7](030-processing-jobs.md#provider-consent-d7)) apply.

## Decision

1. Add the engine spec `cohere:<model>`, by default `cohere:cohere-transcribe-2.0` (changed from `cohere-transcribe-arabic-07-2026` after the Task 2.17 benchmark). The worker calls `POST https://api.cohere.com/v2/audio/transcriptions` with the fields `model`, `language` and `file` (16 kHz mono FLAC) and reads the `text` field of the answer. The key comes from `COHERE_API_KEY`. Without it, Cohere engines are skipped with a warning, like Groq engines without `GROQ_API_KEY`.
2. The default chain is `cohere:cohere-transcribe-2.0,groq:whisper-large-v3-turbo,groq:whisper-large-v3,local`. Groq and local Whisper stay as fallbacks. An engine whose key is not set is skipped with a warning, so a machine with only a Groq key starts with Groq. `groq:whisper-large-v3-turbo` comes before `whisper-large-v3` because it scored better over the whole benchmark set.
3. Do not build a hybrid of Cohere and ElevenLabs. ElevenLabs `scribe_v3` can be added later as another engine.

## Why Cohere

The [Task 2.17 benchmark](#task-217-benchmark) ran every engine through the same speech stage. `cohere-transcribe-2.0` had 9.2% WER, against 15.1% for Cohere's Arabic model and 32.5% for the best Groq configuration. The first measurement, below, came from whole files outside the stage.

On one read recording, called on the whole file outside the stage, Cohere had the lowest word error rate (29.7%) and the lowest Arabic-word error rate (31.7%) of the models tried. ElevenLabs had 32.7% overall and was best on English words (6.7%), but rewrote Egyptian dialect as formal Arabic (53.0% on Arabic words). Groq `whisper-large-v3` in auto mode with hints had 40.0%. A hybrid of Cohere and ElevenLabs reached 28.9%, which does not justify running two providers per window. Full tables are in [ADR 031](031-speech-language-approach.md#results).

## How the engine fits the stage

[Cohere's documentation](https://docs.cohere.com/docs/transcribe) states, for the Arabic model (the engine treats `cohere-transcribe-2.0` the same way):

- **No segment times.** At first the engine read the text only. [Lines and long silences](#lines-and-long-silences-fr-013-2026-12-24) changes this for `cohere-transcribe-2.0`. One request per five-minute window would give one transcript line for up to five minutes, which breaks line timing for [FR-013](../requirements/SRS.md#fr-013) and the track merge of Task 3.13. The engine therefore declares `timestamps = False`. For such an engine the stage joins neighbouring speech regions of the window into chunks of at most 30 seconds of window audio (`TEXT_ONLY_CHUNK_S`) and sends one request per chunk. Each chunk becomes one line from the start of its first region to the end of its last on the track. Chunks with less than 0.5 s of speech or an RMS level below 0.002 (about -54 dBFS) are not sent. Windows, checkpoints and fallback stay per window: if any chunk request fails, the whole window moves to the next engine.
- **Language is required.** Every request carries the language of its window: `ar` or `en`, and `ar` when the window has none. With `--language ar` every chunk is sent as Arabic, and the model handles English terms inside Arabic. With `--language mixed` or `auto`, the local detector labels each speech region and the stage already splits windows where the label changes, so a chunk never mixes languages and English chunks are sent as `en`. The detector needs the `local` extra (Faster-Whisper). Without it the stage warns and every chunk is sent as Arabic. Which mode scores better with Cohere is not measured.
- **No prompt or vocabulary.** The engine declares `prompts = False`, so the stage sends no style prompt and the vocabulary has no effect. The hallucination and repetition guards still run. The low-confidence silence guard has no data, because Cohere returns no confidence. Instead the engine removes noise output by its shape (`clean_text_only` in `guards.py`): tokens containing `@@` markers, tags in angle brackets such as `<hesitation>`, tokens with no letters or digits (emoji, music notes, symbols), and words of four or more letters that are mostly one unit of up to three letters repeated (`ياااا`, `ويويوي`). Numbers are kept.
- **Size.** 25 MB per request. A 30-second FLAC chunk is about 1 MB.
- **Dropped connections.** A network error or a 5xx answer resends the same chunk after 5 and then 15 seconds before the engine cools down for 30 seconds. On a real 28-minute meeting track (Task 3.12), one dropped connection without this resend moved the rest of the window to Groq.
- **Rate limits.** Trial keys allow 20 requests a minute and 1,000 a month ([rate limits](https://docs.cohere.com/docs/rate-limits)) and are for evaluation. A 429 without `Retry-After` waits 15 seconds and retries twice before the engine cools down and the window falls back to Groq. A 401, 403 or 498 cools down every Cohere engine. Chunked requests use about 2 to 3 requests per minute of speech per participant, plus occasional repetition retries.

## Lines and long silences (FR-013, 2026-12-24)

**Status** Implemented with synthetic and scripted tests. One request to the real API on 2026-12-24, with a synthetic clip (an Arabic and English sentence, 20 s of silence, an English sentence), returned a time for every word. The stage split it into two lines that began within 0.02 s of the true times. Word times on real meeting speech are not measured.

**Problem.** The stage removes silence before transcription, so a 30-second chunk could join sentences that were minutes apart on the track. Such a chunk became one line that began at its first sentence, and the transcript is ordered by line start. The later sentences then showed before everything other participants had said in between. Chunk offsets, uploads and clocks were correct. A Whisper segment could cross a removed silence in the same way.

**Decision.** A line never holds speech from both sides of a silence longer than 1 second between two speech regions (`MAX_LINE_SILENCE_S`). Regions carry about 250 ms of padding on each side, so this is about 1.5 seconds without speech.

- **Models with word times.** Cohere documents them for Transcribe 2 and newer. The engine asks with `response_format=verbose_json` and `timestamp_granularities[]=word`. Requests stay as long as before, so the model keeps its context and the request count does not change. The line takes its first and last word's times and is split at each long silence.
- **Models without word times** (`cohere-transcribe-arabic-07-2026`, `cohere-transcribe-03-2026`). Chunks are not joined across a long silence. This sends about four times as many requests (15 instead of 4 per minute of speech on 19 minutes of meeting audio) with less context each.
- **Missing or unusable word times.** The text is kept. A chunk that holds a long silence is sent again, one request per side.
- **Whisper engines.** Their segments are split by the same rule from their word times. A segment that comes without word times stays as it is.
- **Text.** The split cuts the engine's own text by the share of letters before each cut, so punctuation stays and no word is dropped.

Meetings that were already processed keep their old lines until they are processed again.

## Gaps between words (FR-013, 2026-12-27)

The rule above needs the detector to find the silence. Three rules now hold when it does not, or when a word time is slightly off:

- **Gap between words.** A line is also split between two words more than 1 second apart on the track (`MAX_WORD_GAP_S`), even inside one speech region. A word counts for at most 2 seconds, because an engine may stretch it over a pause.
- **First word.** A lone word timed just before a removed silence, but closer to the next word than that silence allows, joins the next word's sentence.
- **Joining.** The meeting timeline joins neighbouring lines of one participant when nobody else spoke in between and the silence is at most 5 seconds, so a pause to think does not start a new line. A joined line is at most 30 seconds long and never crosses a break in the recording. Echoes and repeats do not count as someone speaking.

**Why 1 second.** With a short reply placed in pauses of 0.8 to 5 seconds, 22 in all, a limit of 1 second kept 20 replies in order, 1.5 seconds 18, 2 seconds 15 and 3 seconds 10. A limit of 0.7 seconds kept all 22, but it is close to the error of the word times. Without a reply every pause stayed one line at each limit. The audio was synthetic.

A single region with almost no speech in it is still not sent (`TEXT_ONLY_MIN_RMS`), so a detector that finds no silence can lose a quiet word.

## Alternatives

- **One request per five-minute window.** Fewer requests and more context per request, but only one timestamp per window.
- **Cohere text aligned to Whisper word times.** Keeps longer context, but needs a second engine call for every window and an alignment step.
- **One request per speech region.** The first version of this engine. On the Task 2.18 recording it scored 38.7% WER (Arabic words 35.6%, English words 41.9%), against 29.7% for the whole file, and produced noise lines on short or quiet regions, because the model had little context.
- **`cohere-transcribe-arabic-07-2026` first.** The Arabic fine-tune, proposed first on 2026-12-13. In the Task 2.17 benchmark it wrote English words and sentences in Arabic letters (`One, two, three` as `وان تو ثري`), which gave 18.7% English-word WER against 9.7% for `cohere-transcribe-2.0`.
- **Word timestamps from `cohere-transcribe-2.0`.** Cohere documents word timestamps for this model. Not used at first. Since 2026-12-24 the engine asks for them ([below](#lines-and-long-silences-fr-013-2026-12-24)).
- **ElevenLabs `scribe_v3` first.** Word timestamps and the best English, but formal-Arabic rewriting of the dialect.

## Task 2.17 benchmark

Run on 2026-12-15 with `tm-speech-eval` and speech worker 0.4.0, on a Windows laptop over a home network.

- **Set.** `nova-street-read-2026-12`: two recordings of one team member reading all three roles of the fictional NOVA STREET meeting script (version 2) into a headset microphone, recorded with OBS and converted to 16 kHz mono FLAC. Scenes 1 to 3 (510 reference words) and scenes 4, 5 and 11 (445 words): English only, Egyptian Arabic only and heavy code-switching. 955 reference words in total, both labelled `mixed`.
- **Reference.** The script text. It was not checked by listening, so a word read differently from the script counts as an error.
- **Method.** Each engine alone through the speech stage (same VAD, windows and guards), scored with `tm-norm-1` and no equivalence list. Cohere in `ar` mode, because it takes no vocabulary. Groq in `auto` mode with a 40-term vocabulary list from the script, the best Groq setup in [ADR 031](031-speech-language-approach.md). The local language detector was not installed, so in `auto` mode the engine detected the language and every Cohere chunk was sent as Arabic.
- **Privacy.** The recordings, references and transcripts stay outside Git. Only the numbers below are recorded.

| Engine and mode                                  | WER  | CER  | Arabic-word WER | English-word WER | Unnormalized WER | Speed × real time |
| ------------------------------------------------ | ---- | ---- | --------------- | ---------------- | ---------------- | ----------------- |
| Cohere `cohere-transcribe-2.0`, `ar`             | 9.2  | 6.4  | 8.1             | 9.7              | 26.0             | 18.4              |
| Cohere `cohere-transcribe-arabic-07-2026`, `ar`  | 15.1 | 11.3 | 11.2            | 18.7             | 31.5             | 19.1              |
| Groq `whisper-large-v3-turbo`, `auto` with hints | 32.5 | 24.0 | 36.2            | 27.8             | 49.1             | 2.2               |
| Groq `whisper-large-v3`, `auto` with hints       | 42.3 | 36.5 | 35.4            | 49.9             | 55.5             | 2.1               |

Most remaining `cohere-transcribe-2.0` errors are of form rather than hearing: an English term written in Arabic letters with the article attached (`الـ mic` as `المايك`), plural endings (`shirts` as `shirt`), feminine forms read as masculine and the spoken numbers of the first line. Groq mostly dropped words. On the first recording alone, with a 16-term list, `whisper-large-v3` scored better than turbo (35.9% against 41.0%), so the order of the two Groq models is not settled. Groq's Arabic-only mode lost most English words on that recording (76.5% and 68.0% WER, see [ADR 031](031-speech-language-approach.md#task-217-repeat)).

## Limits

One speaker, a read script, a headset microphone and about 1,000 reference words. The reference is the script text, not a listened-to transcript. The numbers show a clear direction, not an acceptance result. Repeat the comparison on the consented labelled set with per-participant meeting tracks (Task 3.12) before marking NFR-006 Verified.

Cohere was measured in `ar` mode only. With `--language auto` or `mixed` and the `local` extra installed, English chunks are sent as `en`, which is not measured. If Cohere is unavailable, Groq transcribes in the project's mode, and Groq in `ar` mode loses English words, so mixed projects should still use `auto` with a vocabulary list ([ADR 031](031-speech-language-approach.md)).

The trial key allows 1,000 requests a month. At about 2 to 3 requests per minute of speech per participant, a one-hour meeting with three participants needs about 400 to 500 requests, so a trial key covers only a few meetings a month. When the key reaches its limit, the chain falls back to Groq. The trial key cannot carry production use. A paid key or a dedicated deployment is needed beyond the graduation demo.

## Privacy

Cohere is a third-party provider like Groq. Under [ADR 030, D7](030-processing-jobs.md#provider-consent-d7), no real participant's audio goes to it until the active consent notice names that processing. Until then use team members who know about it and synthetic content. The Task 3.11 notice update must name Cohere. The key stays on the server ([FR-038](../requirements/SRS.md#fr-038)) and never appears in logs or errors.

## Consequences

The default chain in `config.py` is Cohere first. The [FR-027](../requirements/SRS.md#fr-027) wording, the speech-to-text row of the [system architecture](../architecture/SYSTEM_ARCHITECTURE.md), step 4 of [ADR 013](013-speech-stage.md) and W8 of [ADR 036](036-worker-job-loop.md) name Cohere before the Groq and Faster-Whisper chain. A worker with Cohere in its chain still needs `--allow-providers` for job audio until the consent notice names Cohere ([ADR 030, D7](030-processing-jobs.md#provider-consent-d7)). Task 3.1 also covers the extraction models, which this record does not choose.
